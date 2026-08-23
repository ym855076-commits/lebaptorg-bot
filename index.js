const TelegramBot = require('node-telegram-bot-api');

const TOKEN = process.env.BOT_TOKEN;
const CHANNEL_ID = process.env.CHANNEL_ID;

if (!TOKEN) {
  console.error("BOT_TOKEN не задан в переменных окружения!");
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, { polling: true });

let lots = [];
let nextId = 1;

function fmtLot(lot) {
  let statusText = lot.closed ? "🔴 <b>Аукцион завершен</b>" : "🟢 <b>Аукцион активен</b>";
  let text = `${statusText}\n\n` +
             `📦 <b>Лот #${lot.id}</b>: ${lot.title}\n` +
             `💰 <b>Текущая ставка:</b> ${lot.price} манат\n`;
  
  if (lot.bids && lot.bids.length > 0) {
    let lastBid = lot.bids[lot.bids.length - 1];
    text += `👤 <b>Лидер:</b> ${lastBid.name}\n`;
  }
  
  return text;
}

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, "Привет! Это бот аукционов Lebap Torg.");
});

bot.onText(/\/addlot (.+)/, async (msg, match) => {
  if (String(msg.from.id) !== process.env.ADMIN_ID) {
    return bot.sendMessage(msg.chat.id, "У вас нет прав администратора.");
  }

  const title = match[1];
  const lot = {
    id: nextId++,
    title: title,
    price: 100,
    bids: [],
    endsAt: Date.now() + 24 * 60 * 60 * 1000,
    closed: false
  };
  
  lots.push(lot);

  const opts = {
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🔥 Сделать ставку (+10 манат)", callback_data: `bid_${lot.id}` }]
      ]
    }
  };

  if (CHANNEL_ID) {
    await bot.sendMessage(CHANNEL_ID, fmtLot(lot), opts);
  }
  
  bot.sendMessage(msg.chat.id, `Лот #${lot.id} успешно создан и опубликован!`);
});

bot.on('callback_query', async (query) => {
  const data = query.data;
  if (!data || !data.startsWith('bid_')) return;
  
  const lotId = parseInt(data.replace('bid_', ''), 10);
  const lot = lots.find((l) => l.id === lotId);
  
  if (!lot) {
    await bot.answerCallbackQuery(query.id, { text: "Лот не найден." });
    return;
  }
  
  if (lot.endsAt < Date.now() || lot.closed) {
    await bot.answerCallbackQuery(query.id, { text: "Торги завершены." });
    return;
  }
  
  lot.price += 10;
  lot.bids.push({ userId: query.from.id, name: query.from.first_name, amount: 10, at: Date.now() });
  
  await bot.answerCallbackQuery(query.id, { text: `Ставка принята: ${lot.price} манат` });
  
  try {
    await bot.editMessageText(fmtLot(lot), {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      parse_mode: "HTML",
      reply_markup: query.message.reply_markup
    });
  } catch (e) {
    // Игнорируем ошибку, если текст не изменился
  }
});

setInterval(async () => {
  const now = Date.now();
  for (const lot of lots) {
    if (!lot.closed && lot.endsAt < now) {
      lot.closed = true;
    }
  }
}, 10000);
