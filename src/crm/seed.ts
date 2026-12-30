import { openDb } from "./db.js";
import { createRepo } from "./repo.js";
import { SAMPLE_LEADS, seedSampleData } from "./sampleData.js";

// Clears the CRM and fills it with the sample leads.
const db = openDb();
db.exec("DELETE FROM audit_log; DELETE FROM tasks; DELETE FROM calls; DELETE FROM leads; DELETE FROM sqlite_sequence;");
seedSampleData(createRepo(db));
console.log(`Seeded ${SAMPLE_LEADS.length} leads.`);
