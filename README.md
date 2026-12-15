# BirgaO‘qi (@birgaoqibot) — Focus & Study Room Mini App

Yolg‘iz dars qilishga qiynaladigan o‘quvchi va talabalar uchun virtual kutubxona va Pomodoro Mini App.

## Imkoniyatlar
- **Umumiy virtual xonalar (WebSocket):** Sokin Kutubxona, IELTS & SAT, Dasturlash & Ish, Tungi Smena.
- **Pomodoro taymer:** 15, 25 va 50 daqiqalik fokus sessiyalari.
- **Jonli reyting:** Kunlik va umumiy o‘qish daqiqalari bo‘yicha real-time reyting.
- **Virtual ballar va Profil do‘koni:** Har bir tugatilgan sessiya uchun ball yig‘ish, profil ramkalari va nishonlarni ochish.
- **Statistikani ulashish:** Kunlik natijalarni Telegram do‘stlarga bir tugma bilan yuborish.

## O‘rnatish va ishga tushirish

1. Paketlarni o‘rnating:
   ```bash
   npm install
   ```

2. `.env.example` faylidan `.env` yarating va ma’lumotlarni kiriting:
   ```bash
   cp .env.example .env
   ```
   - `BOT_TOKEN` — `@BotFather` dan olingan token.
   - `WEBAPP_URL` — Mini App ochiladigan HTTPS manzil (lokal test uchun `ngrok` yoki `cloudflared` ishlatishingiz mumkin).
   - `DEV_MODE=true` — faqat brauzerda Telegramsiz test qilish uchun.

3. Serverni ishga tushiring:
   ```bash
   npm start
   ```

4. `@BotFather` da `/setmenubutton` orqali `WEBAPP_URL` ni asosiy Mini App tugmasi qilib ulang.
