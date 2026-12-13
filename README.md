# סטודיו חתימה מונפשת PRO 3D — כרטיס ביקור מאובטח על GitHub (Private) + Render

חבילה מלאה (ללא ספריות חיצוניות) שמאפשרת:
- לשתף את קוד האפליקציה הפתוח בריפו ציבורי (`signature-studio`).
- לאחסן את כרטיסי הביקור והחתימות של המשתמשים ב**ריפו פרטי (`Private`) נפרד** (`signature-cards-private`) שאף אחד לא יכול לראות.
- לתת לכל משתמש **קישור אישי מאובטח** (`/card/<id>`) שמציג כרטיס ביקור דיגיטלי מלא עם חתימה מונפשת + כפתורים לחיצים לאתר, טלפון, מייל ווואטסאפ — או להוריד כרטיס GIF למחשב בלי לשמור בענן.

## שלבי ההגדרה

1. **ריפו הקוד (ציבורי):** `signature-studio` — מכיל את הקבצים שבחבילה הזו (`server.js`, `package.json`, `.gitignore`, `public/index.html`).
2. **ריפו אחסון פרטי (Private):** פתח ב-GitHub ריפו שני בשם `signature-cards-private` וסמן אותו כ-**Private** (וסמן `Add README` כדי שיהיה בו branch ראשי `main`).
3. **יצירת Token מוגבל רק לריפו הפרטי:**
   - ב-GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
   - תחת **Repository access** בחר **Only select repositories** ← בחר **רק** את `signature-cards-private`.
   - תחת **Repository permissions** הגדר **Contents: Read and write**.
4. **משתני סביבה ב-Render (`Web Service` מחובר ל-`signature-studio`):**
   - `GITHUB_TOKEN` = הטוקן שיצרת
   - `GITHUB_OWNER` = `Extension-404` (שם המשתמש שלך ב-GitHub)
   - `GITHUB_REPO` = `signature-cards-private` (שם הריפו ה-Private!)
   - **Start Command:** `npm start`
   - **כתובת המעורר (Keep-Alive):** `https://YOUR-APP.onrender.com/api/health`
