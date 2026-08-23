// ЛебапТорг — бот для приёма лотов и ставок
// Разворачивается на Railway | Переменные окружения: BOT_TOKEN, ADMIN_CHAT_ID, CHANNEL_ID

const express = require("express");
const TelegramBot = require("node-telegram-bot-api");

const app = express();
app.use(express.json());

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID; // Твой личный chat_id для заявок на модерацию
const CHANNEL_ID = process.env.CHANNEL_ID;       // Публичный канал с лотами
const LOT_FEE = 7;                               // Стоимость размещения лота в манатах
const PAYMENT_PHONE = "+993 63 77 81 88";        // Номер для оплаты

if (!BOT_TOKEN) {
  console.error("BOT_TOKEN не задан в переменных окружения!");
  process.exit(1);
}

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

let lots = [];
let nextId = 1;
const userState = {}; // Хранение шагов создания лота для каждого chatId

function fmtLot(lot) {
  const remainMs = lot.endsAt - Date.now();
  const h = Math.max(0, Math.floor(remainMs / 3600000));
  const m = Math.max(0, Math.floor((remainMs % 3600000) / 60000));
  return (
    `🔨 <b>Лот #${String(lot.id).padStart(3, "0")}</b>\n` +
    `${lot.title}\n\n` +
    `${lot.desc ? lot.desc + "\n\n" : ""}` +
    `💰 Текущая ставка: <b>${lot.price} манат</b>\n` +
    `⏱ Осталось: ${h}ч ${m}м\n` +
    `📊 Ставок: ${lot.bids.length}`
  );
}

function bidKeyboard(lotId) {
  return {
    inline_keyboard: [
      [
        { text: "🔨 +5m", callback_data: `bid_${lotId}_5` },
        { text: "🔨 +10m", callback_data: `bid_${lotId}_10` },
        { text: "🔨 +20m", callback_data: `bid_${lotId}_20` },
      ],
    ],
  };
}

// Старт и главное меню
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(
    msg.chat.id,
    "Добро пожаловать в ЛебапТорг! 🔨\n\n" +
      "Здесь проходят живые аукционы на 24 часа.\n\n" +
      "/sell — выставить свой лот (7 манат за размещение)\n" +
      "/lots — посмотреть активные лоты"
  );
});

// Запуск создания лота
bot.onText(/\/sell/, (msg) => {
  userState[msg.chat.id] = { step: "title", draft: {} };
  bot.sendMessage(msg.chat.id, "Название товара?");
});

// Просмотр активных лотов
bot.onText(/\/lots/, async (msg) => {
  const active = lots.filter((l) => l.endsAt > Date.now() && !l.closed);
  if (active.length === 0) {
    bot.sendMessage(msg.chat.id, "Сейчас активных лотов нет.");
    return;
  }
  for (const lot of active) {
    await bot.sendMessage(msg.chat.id, fmtLot(lot), {
      parse_mode: "HTML",
      reply_markup: bidKeyboard(lot.id),
    });
  }
});

// Пошаговый диалог при подаче товара
bot.on("message", (msg) => {
  const chatId = msg.chat.id;
  const state = userState[chatId];
  if (!state || msg.text?.startsWith("/")) return;

  if (state.step === "title") {
    state.draft.title = msg.text;
    state.step = "price";
    bot.sendMessage(chatId, "Стартовая цена, манат?");
  } else if (state.step === "price") {
    const price = parseInt(msg.text, 10);
    if (isNaN(price)) {
      bot.sendMessage(chatId, "Введи число, например: 100");
      return;
    }
    state.draft.price = price;
    state.step = "desc";
    bot.sendMessage(chatId, "Короткое описание (состояние, комплектация)?");
  } else if (state.step === "desc") {
    state.draft.desc = msg.text;
    state.step = "phone";
    bot.sendMessage(chatId, "Твой номер для связи с покупателем?");
  } else if (state.step === "phone") {
    state.draft.phone = msg.text;
    state.step = "confirm";
    bot.sendMessage(
      chatId,
      `Проверь лот:\n\n` +
      `📦 <b>${state.draft.title}</b>\n` +
      `Старт: ${state.draft.price} манат\n` +
      `Описание: ${state.draft.desc}\n` +
      `Телефон: ${state.draft.phone}\n\n` +
      `Размещение стоит ${LOT_FEE} манат. Переведи на ${PAYMENT_PHONE}, затем нажми /confirm.`,
      { parse_mode: "HTML" }
    );
  }
});

// Подтверждение перевода средств пользователем
bot.onText(/\/confirm/, async (msg) => {
  const chatId = msg.chat.id;
  const state = userState[chatId];
  if (!state || state.step !== "confirm") return;

  const lot = {
    id: nextId++,
    title: state.draft.title,
    price: state.draft.price,
    desc: state.draft.desc,
    phone: state.draft.phone,
    sellerChatId: chatId,
    bids: [],
    endsAt: Date.now() + 24 * 60 * 60 * 1000,
    closed: false,
  };
  lots.push(lot);
  delete userState[chatId];

  bot.sendMessage(chatId, "Заявка отправлена на проверку. После подтверждения оплаты лот выйдет в эфир 🔨");

  if (ADMIN_CHAT_ID) {
    bot.sendMessage(
      ADMIN_CHAT_ID,
      `Новая заявка на лот #${lot.id} от ${msg.from.first_name} (@${msg.from.username || "—"}):\n\n` +
      `${fmtLot(lot)}\nТелефон продавца: ${lot.phone}\n\n` +
      `Подтвердить оплату: /approve_${lot.id}`,
      { parse_mode: "HTML" }
    );
  }
});

// Модерация и публикация организатором
bot.onText(/\/approve_(\d+)/, async (msg, match) => {
  if (ADMIN_CHAT_ID && String(msg.chat.id) !== String(ADMIN_CHAT_ID)) return;
  
  const lotId = parseInt(match[1], 10);
  const lot = lots.find((l) => l.id === lotId);
  
  if (!lot) {
    bot.sendMessage(msg.chat.id, "Лот не найден.");
    return;
  }
  
  lot.endsAt = Date.now() + 24 * 60 * 60 * 1000; // Таймер идет с момента публикации
  
  if (CHANNEL_ID) {
    await bot.sendMessage(CHANNEL_ID, fmtLot(lot), {
      parse_mode: "HTML",
      reply_markup: bidKeyboard(lot.id),
    });
  }
  
  bot.sendMessage(msg.chat.id, `Лот #${lotId} успешно опубликован.`);
  bot.sendMessage(lot.sellerChatId, `Твой лот #${lotId} опубликован и торги начались! 🔨`);
});

// Обработка кликов по кнопкам ставок
bot.on("callback_query", async (query) => {
  const dataParts = query.data.split("_");
  if (dataParts.length < 3 || dataParts[0] !== "bid") return;

  const lotId = parseInt(dataParts[1], 10);
  const amount = parseInt(dataParts[2], 10);

  const lot = lots.find((l) => l.id === lotId);
  if (!lot) return bot.answerCallbackQuery(query.id, { text: "Лот не найден" });
  if (lot.endsAt < Date.now() || lot.closed) return bot.answerCallbackQuery(query.id, { text: "Торги завершены" });

  lot.price += amount;
  lot.bids.push({ userId: query.from.id, name: query.from.first_name, amount, at: Date.now() });

  await bot.answerCallbackQuery(query.id, { text: `Ставка принята: +${amount} манат (Всего: ${lot.price})` });
  
  try {
    await bot.editMessageText(fmtLot(lot), {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      parse_mode: "HTML",
      reply_markup: bidKeyboard(lot.id),
    });
  } catch (e) {
    // Игнорируем ошибку, если текст сообщения не изменился
  }
});

// Автоматическое завершение аукционов по истечении времени
setInterval(async () => {
  const now = Date.now();
  for (const lot of lots) {
    if (!lot.closed && lot.endsAt < now) {
      lot.closed = true;
      const winner = lot.bids.length > 0 ? lot.bids[lot.bids.length - 1] : null;
      
      const text = winner
        ? `🏁 Лот #${lot.id} («${lot.title}») завершён!\nПобедитель: ${winner.name} — ${lot.price} манат\n📞 Связь с продавцом: ${lot.phone}`
        : `🏁 Лот #${lot.id} («${lot.title}») завершён без ставок.`;
      
      if (CHANNEL_ID) bot.sendMessage(CHANNEL_ID, text);
      if (lot.sellerChatId) bot.sendMessage(lot.sellerChatId, text);
    }
  }
}, 30000);

// Health-check сервер для Railway
app.get("/", (req, res) => res.send("ЛебапТорг бот успешно работает"));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server is running on port ${PORT}`));
