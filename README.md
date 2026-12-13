# Baba Angrez Server (English Seekho)

Yeh chhota sa Node.js server Gemini API key ko **sirf server par** rakhta hai.
App (APK) mein ab koi key nahi hai. App server ko baat bhejti hai, server
Gemini se jawab le kar app ko wapis deta hai.

```
Phone app  --->  Baba Angrez server (Render)  --->  Gemini API
                 (GEMINI_API_KEY yahan hai)
```

## Endpoints

| Method | Path          | Kaam |
|--------|---------------|------|
| GET    | `/health`     | `{ "ok": true }` (server zinda hai?) |
| POST   | `/api/chat`   | Sirf Awaz se Seekho (Baba ka voice lesson). Body: `{ "history": [{ "user": "...", "baba": "..." }], "message": "..." }` (aur lesson ke liye: `askedQuestion`, `nextQuestion`, `userName`, `lessonTitle`). Jawab: `{ "english", "urdu", "roman_urdu" }` |
| POST   | `/api/ustaad` | Baba Angrez chat / quiz screen |
| POST   | `/api/photo`  | Camera se Seekho (photo, base64) |

- CORS: har origin ke liye on hai.
- Rate limit: har IP se 1 minute mein zyada se zyada 30 requests. Is se zyada par `429` milta hai.
- Prompts (Baba ki hidayat) `server.js` mein hain.

## Apne computer par test (optional)

Node.js 20 ya naya chahiye.

```bash
cd server
npm install
cp .env.example .env          # phir .env mein GEMINI_API_KEY= ke aage apni key likho
npm start
```

Browser mein `http://localhost:3000/health` kholo. `{"ok":true}` aana chahiye.

`.env` file `.gitignore` mein hai. Yeh GitHub par **nahi** jaani chahiye.

## Render Free Tier par deploy (step by step)

1. **Code GitHub par daalo.** Poora `english_seekho` project ek **private** GitHub repo
   mein push karo. Push se pehle check karo ke kisi file mein key nahi hai.
   `.env` files `.gitignore` ki wajah se push nahi hongi.
2. [render.com](https://render.com) par account banao. GitHub se sign in karna sab se aasan hai.
3. Dashboard mein **New +** > **Web Service** dabao.
4. Apna GitHub repo chuno (pehli dafa Render ko repo ki ijazat deni hogi).
5. Settings yeh likho:
   - **Name:** `baba-angrez-server` (ya jo pasand ho)
   - **Region:** Singapore (Pakistan ke qareeb)
   - **Branch:** `main`
   - **Root Directory:** `server`
   - **Runtime / Language:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** **Free**
6. Neeche **Environment Variables** mein **Add Environment Variable** dabao:
   - **Key:** `GEMINI_API_KEY`
   - **Value:** apni NAYI Gemini key (Google AI Studio se)

   (Optional) `GEMINI_MODELS` = `gemini-4-hydrogen,gemini-3.5-flash-lite,gemini-3.8-flash`
   agar models badalne hon.
7. **Deploy Web Service** dabao. 2 se 3 minute mein "Live" likha aayega.
8. Upar aapka URL hoga, jaise `https://baba-angrez-server.onrender.com`.
   Browser mein `https://baba-angrez-server.onrender.com/health` kholo:
   `{"ok":true}` aana chahiye.
9. Flutter app mein `lib/gemini.dart` kholo aur yeh line badlo:
   ```dart
   const String serverUrl = "https://baba-angrez-server.onrender.com/api/chat";
   ```
   Phir app dobara build karo.

### Key baad mein badalni ho
Render Dashboard > aapki service > **Environment** > `GEMINI_API_KEY` edit karo >
**Save Changes**. Render khud server dobara chala deta hai. App mein kuch nahi badalna.

### Free Tier ki zaroori baatein
- 15 minute koi request na aaye to free server **so jata hai**. Agli request par
  jaagne mein ~1 minute lag sakta hai. Is liye app start hote hi `/health` ko call
  karti hai (server jaga deti hai), aur 75 second tak jawab ka intezar karti hai.
- Is se bachne ke liye paid instance le sakte ho, ya koi uptime monitor (jaise
  UptimeRobot) har 10 minute `/health` ko call kare.
- Server ke logs: Render Dashboard > service > **Logs**. Logs mein key kabhi print nahi hoti.

## Google AI Studio / Cloud mein key ki settings

1. Purani key (jo APK mein thi) **Delete** karo.
2. Nayi key banao: [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
3. Google Cloud Console > APIs & Services > Credentials > key kholo:
   - **API restrictions:** sirf **Generative Language API**.
   - **Application restrictions:** **None**. Ab key phone se nahi, server se use hoti hai,
     is liye "Android apps" restriction mat lagao, warna server ki requests reject hongi.
4. Key sirf Render ke Environment mein likho. Code, zip ya README mein kabhi nahi.

## Hifazat ke baare mein
Key ab app mein nahi hai, lekin server ka URL app mein hai. Koi bhi yeh URL use kar
sakta hai. Is liye server sirf Baba ke kaam karta hai (apne prompts ke saath) aur
har IP par 30 requests/minute ki had hai. Google AI Studio mein apna usage aur
quota dekhte rehna.
