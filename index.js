 const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const cors = require("cors");

const app = express();
app.use(express.json());
app.use(cors());

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID;
const CHANNEL_ID = process.env.CHANNEL_ID;
const LOT_FEE = 7; 

if (!BOT_TOKEN) {
    console.error("BOT_TOKEN не задан в переменных окружения!");
    process.exit(1);
}

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

let lots = [];
let nextId = 1;
const userStates = {};
const pendingLots = {};

function fmtLot(lot) {
    const remainMs = lot.endsAt - Date.now();
    const h = Math.max(0, Math.floor(remainMs / 3600000));
    const m = Math.max(0, Math.floor((remainMs % 3600000) / 60000));
    return `🔨 **Лот #${String(lot.id).padStart(3, '0')}**\n` +
           `📌 ${lot.title}\n\n` +
           `📝 ${lot.desc}\n\n` +
           `💰 Текущая ставка: **${lot.price} манат**\n` +
           `⏱ Осталось: ${h}ч ${m}м\n` +
           `📊 Ставок: ${lot.bidsCount}\n` +
           `📞 Телефон продавца: ${lot.phone}`;
}

bot.onText(/\/start/, (msg) => {
    bot.sendMessage(msg.chat.id, 
        "Добро пожаловать в ЛебапТорг! 🔨\n\n" +
        "/sell — выставить свой лот (фото, описание, цена)\n" +
        "/lots — посмотреть активные лоты"
    );
});

bot.onText(/\/cancel/, (msg) => {
    delete userStates[msg.chat.id];
    bot.sendMessage(msg.chat.id, "Действие отменено. Введите /sell для создания нового лота.");
});

bot.onText(/\/sell/, (msg) => {
    userStates[msg.chat.id] = { step: 'title' };
    bot.sendMessage(msg.chat.id, "📦 Название товара?");
});

bot.onText(/\/lots/, (msg) => {
    if (lots.length === 0) {
        bot.sendMessage(msg.chat.id, "Сейчас активных лотов нет.");
        return;
    }
    lots.forEach(l => {
        bot.sendMessage(msg.chat.id, fmtLot(l), { parse_mode: "Markdown" });
    });
});

bot.on('message', (msg) => {
    const chatId = msg.chat.id;
    if (!userStates[chatId]) return;
    const state = userStates[chatId];

    if (msg.text && msg.text.startsWith('/')) return;

    if (state.step === 'title') {
        state.title = msg.text;
        state.step = 'price';
        bot.sendMessage(chatId, "💵 Стартовая цена (в манатах)?");
    } else if (state.step === 'price') {
        const price = parseInt(msg.text);
        if (isNaN(price)) {
            bot.sendMessage(chatId, "Пожалуйста, введите число для цены.");
            return;
        }
        state.price = price;
        state.step = 'desc';
        bot.sendMessage(chatId, "📝 Короткое описание (состояние, комплектация)?");
    } else if (state.step === 'desc') {
        state.desc = msg.text;
        state.step = 'photo';
        bot.sendMessage(chatId, "📸 Пришлите фотографию товара:");
    } else if (state.step === 'photo') {
        if (!msg.photo || msg.photo.length === 0) {
            bot.sendMessage(chatId, "Пожалуйста, отправьте именно фотографию.");
            return;
        }
        state.photo = msg.photo[msg.photo.length - 1].file_id;
        state.step = 'phone';
        bot.sendMessage(chatId, "📞 Ваш номер телефона для связи? (можно написать текстом, например: +993...)");
    } else if (state.step === 'phone') {
        state.phone = msg.text || (msg.contact ? msg.contact.phone_number : "Не указан");
        
        const lotId = nextId++;
        pendingLots[lotId] = {
            id: lotId,
            title: state.title,
            price: state.price,
            desc: state.desc,
            photo: state.photo,
            phone: state.phone,
            sellerChatId: chatId
        };

        delete userStates[chatId];

        // Отправка админу на проверку
        const adminText = `📢 Новая заявка на лот #${lotId} от @${msg.from.username || msg.from.first_name}:\n\n` +
                          `Товар: ${state.title}\nЦена: ${state.price} манат\nТелефон: ${state.phone}\n\n` +
                          `Размещение стоит ${LOT_FEE} манат.\nПодтвердить оплату и опубликовать: /approve_${lotId}`;
        
        bot.sendPhoto(ADMIN_CHAT_ID, state.photo, {
            caption: adminText
        });

        bot.sendMessage(chatId, "✅ Заявка отправлена на проверку. После подтверждения оплаты лот выйдет в эфир 🔨");
    }
});

// Обработка одобрения админом
bot.onText(/\/approve_(\d+)/, (msg, match) => {
    if (String(msg.chat.id) !== String(ADMIN_CHAT_ID)) return;
    const lotId = parseInt(match[1]);
    const lotData = pendingLots[lotId];

    if (!lotData) {
        bot.sendMessage(msg.chat.id, "Лот не найден или уже опубликован.");
        return;
    }

    const newLot = {
        id: lotData.id,
        title: lotData.title,
        desc: lotData.desc,
        price: lotData.price,
        bidsCount: 0,
        endsAt: Date.now() + 24 * 3600 * 1000,
        phone: lotData.phone
    };

    lots.push(newLot);
    delete pendingLots[lotId];

    // Публикация в канал
    bot.sendPhoto(CHANNEL_ID, lotData.photo, {
        caption: fmtLot(newLot),
        parse_mode: "Markdown",
        reply_markup: {
            inline_keyboard: [
                [
                    { text: "🔨 +5 манат", callback_data: `bid_${newLot.id}_5` },
                    { text: "🔨 +10 манат", callback_data: `bid_${newLot.id}_10` },
                    { text: "🔨 +20 манат", callback_data: `bid_${newLot.id}_20` }
                ]
            ]
        }
    });

    bot.sendMessage(msg.chat.id, `Лот #${lotId} успешно опубликован в канале! 🎉`);
    bot.sendMessage(lotData.sellerChatId, `Ваш лот #${lotId} успешно опубликован и торги начались! 🔨`);
});

// Обработка ставок кнопками в канале
bot.on('callback_query', (query) => {
    const data = query.data;
    if (data.startsWith('bid_')) {
        const parts = data.split('_');
        const lotId = parseInt(parts[1]);
        const addSum = parseInt(parts[2]);

        const lot = lots.find(l => l.id === lotId);
        if (!lot) {
            bot.answerCallbackQuery(query.id, { text: "Лот не найден или завершен.", show_alert: true });
            return;
        }

        lot.price += addSum;
        lot.bidsCount += 1;

        bot.editMessageCaption(fmtLot(lot), {
            chat_id: query.message.chat.id,
            message_id: query.message.message_id,
            parse_mode: "Markdown",
            reply_markup: query.message.reply_markup
        });

        bot.answerCallbackQuery(query.id, { text: `Ставка принята! Новая цена: ${lot.price} манат` });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});     
