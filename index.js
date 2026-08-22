// ЛебапТорг — бот для приёма лотов и ставок
// Разворачивается на Railway так же, как lebap-bot
// Нужны переменные окружения: BOT_TOKEN, ADMIN_CHAT_ID, CHANNEL_ID (куда публикуются лоты)

const express = require("express");
const TelegramBot = require("node-telegram-bot-api");

const app = express();
app.use(express.json());

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID; // твой личный chat_id — куда шлём заявки на модерацию
const CHANNEL_ID = process.env.CHANNEL_ID;       // @lebaptorg — публичный канал с лотами
const LOT_FEE = 7; // манат, размещение лота

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// В памяти для простоты; когда лотов станет много — перенести на Railway PostgreSQL
let lots = [];
let nextId = 1;
const userState = {}; // chatId -> { step, draft }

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

// ====== /start и приём нового лота ======
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(
    msg.chat.id,
    "Добро пожаловать в ЛебапТорг! 🔨\n\n" +
      "Здесь проходят живые аукционы на 24 часа.\n\n" +
      "/sell — выставить свой лот (7 манат за размещение)\n" +
      "/lots — посмотреть активные лоты"
  );
});

bot.onText(/\/sell/, (msg) => {
  userState[msg.chat.id] = { step: "title", draft: {} };
  bot.sendMessage(msg.chat.id, "Название товара?");
});

bot.onText(/\/lots/, async (msg) => {
  const active = lots.filter((l) => l.endsAt > Date.now());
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

// ====== пошаговый диалог создания лота ======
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
      `Проверь лот:\n\n${state.draft.title}\nСтарт: ${state.draft.price} манат\n${state.draft.desc}\nТелефон: ${state.draft.phone}\n\n` +
        `Размещение стоит ${LOT_FEE} манат. Переведи на +993 63 77 81 88, затем нажми /confirm.`
    );
  }
});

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
  };
  lots.push(lot);
  delete userState[chatId];

  bot.sendMessage(chatId, "Заявка отправлена на проверку. После подтверждения оплаты лот выйдет в эфир 🔨");

  if (ADMIN_CHAT_ID) {
    bot.sendMessage(
      ADMIN_CHAT_ID,
      `Новая заявка на лот #${lot.id} от ${msg.from.first_name} (@${msg.from.username || "—"}):\n\n${fmtLot(lot)}\n\nПодтвердить оплату: /approve_${lot.id}`,
      { parse_mode: "HTML" }
    );
  }
});

// ====== модерация — публикация лота после подтверждения оплаты ======
bot.onText(/\/approve_(\d+)/, async (msg, match) => {
  if (String(msg.chat.id) !== String(ADMIN_CHAT_ID)) return; // только организатор
  const lotId = parseInt(match[1], 10);
  const lot = lots.find((l) => l.id === lotId);
  if (!lot) {
    bot.sendMessage(msg.chat.id, "Лот не найден.");
    return;
  }
  lot.endsAt = Date.now() + 24 * 60 * 60 * 1000; // таймер стартует с момента публикации
  if (CHANNEL_ID) {
    await bot.sendMessage(CHANNEL_ID, fmtLot(lot), {
      parse_mode: "HTML",
      reply_markup: bidKeyboard(lot.id),
    });
  }
  bot.sendMessage(msg.chat.id, `Лот #${lotId} опубликован.`);
  bot.sendMessage(lot.sellerChatId, `Твой лот #${lotId} опубликован и торги начались! 🔨`);
});

// ====== обработка ставок ======
bot.on("callback_query", async (query) => {
  const [, lotIdStr, amountStr] = query.data.split("_");
  const lot = lots.find((l) => l.id === parseInt(lotIdStr, 10));
  if (!lot) return bot.answerCallbackQuery(query.id, { text: "Лот не найден" });
  if (lot.endsAt < Date.now()) return bot.answerCallbackQuery(query.id, { text: "Торги завершены" });

  const amount = parseInt(amountStr, 10);
  lot.price += amount;
  lot.bids.push({ userId: query.from.id, name: query.from.first_name, amount, at: Date.now() });

  await bot.answerCallbackQuery(query.id, { text: `Ставка принята: ${lot.price} манат` });
  try {
    await bot.editMessageText(fmtLot(lot), {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      parse_mode: "HTML",
      reply_markup: bidKeyboard(lot.id),
    });
  } catch (e) {
    // сообщение могло не измениться — игнорируем
  }
});

// ====== завершение аукционов по таймеру ======
setInterval(async () => {
  const now = Date.now();
  for (const lot of lots) {
    if (!lot.closed && lot.endsAt < now) {
      lot.closed = true;
      const winner = lot.bids[lot.bids.length - 1];
      const text = winner
        ? `🏁 Лот #${lot.id} «${lot.title}» завершён!\nПобедитель: ${winner.name} — ${lot.price} манат\nСвязь с продавцом: ${lot.phone}`
        : `🏁 Лот #${lot.id} «${lot.title}» завершён без ставок.`;
      if (CHANNEL_ID) bot.sendMessage(CHANNEL_ID, text);
      bot.sendMessage(lot.sellerChatId, text);
    }
  }
}, 30000);

// ====== простой health-check для Railway ======
app.get("/", (req, res) => res.send("ЛебапТорг бот работает"));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server on ${PORT}`));
