import type { Repo } from "./repo.js";

// Sample leads used by `npm run seed` and by the evals, so both start from the same CRM.
// Two "Ravi"s on purpose, to test that the agent asks which one.
export const SAMPLE_LEADS = [
  { name: "Ravi Kumar", company: "Acme Logistics", phone: "+919848012345", email: "ravi@acme.example", source: "Website" },
  { name: "Ravi Teja", company: "Zen Interiors", phone: "+919701234567", source: "Facebook Ads" },
  { name: "Priya Sharma", company: "Nexa Foods", phone: "+919876543210", email: "priya@nexa.example", source: "Referral" },
  { name: "Arjun Mehta", company: "BrightPath Academy", phone: "+919123456780", source: "IndiaMART" },
  { name: "Sneha Reddy", company: "GreenLeaf Pharma", phone: "+918008001234", email: "sneha@greenleaf.example", source: "Website" },
];

// Ids 1-5 in the order above. Ravi Kumar ends up Contacted, Priya Sharma Qualified, the rest New.
// Two calls are logged (ids 1 and 2).
export function seedSampleData(repo: Repo) {
  for (const l of SAMPLE_LEADS) repo.createLead(l);
  repo.updateStage(1, "Contacted", false);
  repo.logCall(1, { duration_minutes: 6, outcome: "call back later", notes: "Busy, asked to call next week" });
  repo.updateStage(3, "Qualified", false);
  repo.logCall(3, { duration_minutes: 12, outcome: "interested", notes: "Wants pricing for 20 seats" });
}
