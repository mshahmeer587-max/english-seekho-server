# Baba Angrez Server on Netlify Functions (Free plan)

Yeh folder aapke GitHub repo **english-seekho-server** ka naya roop hai.
Gemini API key **sirf Netlify** ke Environment Variables mein rehti hai.
App (APK) mein, code mein, ya GitHub par kabhi key nahi hoti.

```
Phone app  --->  Netlify Functions (/api/chat ...)  --->  Gemini API
                 (GEMINI_API_KEY yahan hai)
```

## Files

```
english-seekho-server/
├── netlify.toml                 # functions folder + /api/* redirect
├── package.json
├── .env.example                 # sirf naam: GEMINI_API_KEY=   (key nahi)
├── .gitignore                   # .env kabhi GitHub par nahi jayegi
├── public/index.html            # chhota sa page (Netlify ko ek page chahiye)
└── netlify/
    ├── lib/baba.js              # saari logic: prompts, Gemini, rate limit, CORS
    └── functions/
        ├── chat.js              # POST /api/chat    (Sirf Awaz se Seekho, Baba ka lesson)
        ├── ustaad.js            # POST /api/ustaad  (Baba Angrez chat / quiz)
        ├── photo.js             # POST /api/photo   (Camera se Seekho)
        └── health.js            # GET  /health      -> { "ok": true }
```

`/api/chat` bilkul pehle jaisa hai: app `{ history: [{user, baba}], message }`
(aur lesson ke liye `askedQuestion`, `nextQuestion`, `userName`, `lessonTitle`) bhejti hai,
jawab `{ english, urdu, roman_urdu }` aata hai. Baba ka prompt wohi hai
("teacher who NEVER stops"), aur lesson ka silsila app mein hai, is liye woh bhi wohi rehta hai.

---

## Step 1: GitHub par push karo

Aapke paas pehle se repo **english-seekho-server** hai (purana Express `server.js` wala).

1. Repo apne computer par kholo (ya clone karo):
   ```bash
   git clone https://github.com/APNA_USERNAME/english-seekho-server.git
   cd english-seekho-server
   ```
2. Is folder (`server_netlify`) ki **saari** files repo ke andar copy karo, taake
   `netlify.toml` repo ki **root** mein ho (sab se upar wale folder mein).
   Chhupi files bhi copy karna: `.gitignore` aur `.env.example`.
3. Purani files (`server.js`, `node_modules/`) rakh bhi sakte ho, Netlify unhein
   use nahi karega. Saaf rakhne ke liye `server.js` delete kar sakte ho.
4. Push se pehle check karo ke kisi file mein key nahi hai:
   ```bash
   git grep -n "AIza"
   ```
   Kuch nahi aana chahiye. `.env` file `.gitignore` ki wajah se push nahi hogi.
5. Push karo:
   ```bash
   git add .
   git commit -m "Netlify Functions version"
   git push
   ```
   (Agar `git push` naam/password maange to GitHub Desktop app se bhi push kar sakte ho.)

## Step 2: Netlify par repo jodo

1. [app.netlify.com](https://app.netlify.com) kholo. **Sign up** karte waqt
   **GitHub** se sign up karo (Free plan).
2. **Add new project** (ya "Add new site") > **Import an existing project** dabao.
3. **GitHub** chuno. Netlify ko GitHub ki ijazat do. Agar repo list mein na aaye to
   "Configure the Netlify app on GitHub" se **english-seekho-server** ki ijazat do.
4. Repo **english-seekho-server** chuno.
5. Build settings Netlify khud `netlify.toml` se le lega. Agar khud likhna pade:
   - **Branch to deploy:** `main`
   - **Base directory:** khali
   - **Build command:** khali
   - **Publish directory:** `public`
   - **Functions directory:** `netlify/functions`

## Step 3: GEMINI_API_KEY Netlify mein lagao

Deploy se pehle (isi page par) **Add environment variables** milega. Agar wahan
nahi lagaya to baad mein:

1. Apni site kholo > **Project configuration** (ya **Site configuration**) >
   **Environment variables** > **Add a variable** > **Add a single variable**.
2. **Key:** `GEMINI_API_KEY`
3. **Value:** apni **NAYI** Gemini key (Google AI Studio se). Option mile to
   **"Contains secret values"** par tick karo.
4. **Scopes:** "All scopes" (ya kam se kam **Functions** zaroor ho).
5. **Create variable** dabao.
6. (Optional) `GEMINI_MODELS` = `gemini-3.5-flash-lite,gemini-flash-lite-latest`
   agar models badalne hon.

Zaroori: variable lagane ya badalne ke baad dobara deploy karo:
**Deploys** > **Trigger deploy** > **Deploy project** (ya "Deploy site").

## Step 4: Deploy aur test

1. **Deploy** dabao. 1 se 2 minute mein status **Published** ho jayega.
2. Upar aapka URL hoga, jaise `https://baba-angrez.netlify.app`.
   (Naam badalna ho: **Project configuration > Change project name**.)
3. Browser mein kholo: `https://baba-angrez.netlify.app/health`
   Jawab: `{"ok":true}`
4. Chat test (Windows PowerShell):
   ```powershell
   Invoke-RestMethod -Method Post -Uri "https://baba-angrez.netlify.app/api/chat" `
     -ContentType "application/json" `
     -Body '{"history":[],"message":"mera naam Ali hai","askedQuestion":"What is your name?","nextQuestion":"Now tell me, how old are you?"}'
   ```
   Ya Mac / Linux / Git Bash:
   ```bash
   curl -X POST https://baba-angrez.netlify.app/api/chat \
     -H "Content-Type: application/json" \
     -d '{"history":[],"message":"mera naam Ali hai","askedQuestion":"What is your name?","nextQuestion":"Now tell me, how old are you?"}'
   ```
   Jawab mein `english`, `urdu`, `roman_urdu` aane chahiye.
   - `{"error":"not_configured"}` = `GEMINI_API_KEY` nahi lagi, ya lagane ke baad deploy nahi kiya.
   - `{"error":"gemini_400"}` ya `gemini_403` = key ghalat hai ya us par restriction hai.
   - `{"error":"gemini_504"}` = Gemini 10 second mein jawab nahi de saka, dobara try karo.
5. Logs: site > **Logs** > **Functions** > `chat`. Logs mein key kabhi print nahi hoti.

## Step 5: App mein URL lagao

`lib/gemini.dart` mein:
```dart
const String serverUrl = "https://baba-angrez.netlify.app/api/chat";
```
Phir:
```bash
flutter pub get
flutter build appbundle --release
```

---

## Free plan ki zaroori baatein

- **10 second ki had:** Free plan par har function 10 second ke baad band ho jata hai.
  Is liye server sab se tez models (flash-lite) pehle try karta hai aur 9 second par
  ruk kar app ko jawab de deta hai. Photo wale jawab kabhi kabhi is had se lambe ho
  sakte hain; tab app "thora masla ho gaya" dikhayegi, dobara try karna.
- **Credits:** Free plan mein har mahine mehdood credits hote hain. Khatam hone par
  Netlify site band kar deta hai jab tak agla mahina na aaye. Usage:
  **Team > Usage / Billing**.
- **Rate limit:** har IP se 1 minute mein 30 requests. Serverless mein yeh ginti har
  chalte instance ki apni hoti hai, is liye yeh "best effort" hai.
- **gemini-2.0-flash** Google ne June 2026 mein band kar diya, is liye istemal nahi kiya.

## Google key ki settings
1. Purani key **Delete** karo, nayi banao: [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
2. Google Cloud Console > APIs & Services > Credentials > key:
   - **API restrictions:** sirf **Generative Language API**
   - **Application restrictions:** **None** (key server se use hoti hai, phone se nahi)
3. Key sirf Netlify ke Environment variables mein. Code, zip, README ya GitHub mein kabhi nahi.

## Apne computer par test (optional)
```bash
npm install -g netlify-cli
cp .env.example .env     # .env mein GEMINI_API_KEY= ke aage key likho (yeh file push nahi hogi)
netlify dev
```
Phir `http://localhost:8888/health` kholo.
