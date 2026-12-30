import { openDb } from "./db.js";
import { createApp } from "./app.js";

const port = Number(process.env.CRM_PORT ?? 4000);
const db = openDb();

createApp(db).listen(port, () => {
  console.log(`Mock CRM running at http://localhost:${port}`);
});
