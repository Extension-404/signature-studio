# סטודיו חתימה מונפשת PRO 3D — פריסה ב-GitHub + Render

חבילה מלאה (ללא ספריות חיצוניות) המאפשרת לשתף את הקוד הפתוח ב-GitHub תוך שמירה מלאה על ה-Token שלך ב-Render, ואחסון קבוע של חתימות ה-GIF בריפו שלך עם טעינה מהירה 24/7 דרך `jsDelivr`.

## שלבי הפריסה (5 דקות)

1. **העלאה ל-GitHub:**
   - צור ריפו ציבורי חדש ב-GitHub (למשל `signature-studio`) והעלה אליו את כל הקבצים שבחבילה (`server.js`, `package.json`, `.gitignore`, `public/index.html`).
   - **חשוב:** ה-Token לעולם לא נמצא בקוד.

2. **יצירת Token מוגבל רק לריפו הזה:**
   - ב-GitHub היכנס ל-**Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
   - בחר **Only select repositories** ← בחר רק את הריפו `signature-studio`.
   - תחת **Repository permissions** הגדר **Contents: Read and write**.
   - העתק את הטוקן שנוצר.

3. **פריסה ב-Render:**
   - ב-Render לחץ **New + → Web Service** ובחר את הריפו מ-GitHub.
   - הגדרות:
     - **Runtime:** Node
     - **Build Command:** השאר ריק (אין תלויות חיצוניות!)
     - **Start Command:** `npm start`
   - תחת **Environment Variables** הוסף 3 משתנים:
     - `GITHUB_TOKEN` = הטוקן שיצרת
     - `GITHUB_OWNER` = שם המשתמש שלך ב-GitHub
     - `GITHUB_REPO` = שם הריפו (למשל `signature-studio`)
   - לחץ **Create Web Service**.

4. **טיפ לחיסכון מקסימלי בשעות Render (אופציונלי):**
   - אפשר לארח את `public/index.html` גם ב-**GitHub Pages** (0 שעות Render!), ופשוט לעדכן בתחילת הסקריפט את השורה `const API_BASE='https://YOUR-APP.onrender.com';`. כך Render מתעורר רק ל-2 שניות כשמישהו לוחץ "צור קישור אוטומטי".
