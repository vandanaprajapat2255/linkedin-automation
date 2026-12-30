# Testing report (2026-12-30)

**Automated:** 11 end-to-end tests, 11 passed (`cd backend && npm test`). They run the real server and database. **Claude and LinkedIn are local stand-ins**, so a pass shows this software behaves correctly, not that the live services accept it.

**Browser:** headless Edge walked setup, post creation, image attach, approval, carousel PDF, lead create and update, and all 12 pages at 1280px and 390px wide. No script errors (one missing icon, fixed afterwards) and no page wider than the screen. Wide tables scroll sideways on phones.

| # | Area | Result | What was checked |
|---|---|---|---|
| 1 | AI content generation | PASS (stand-in) / live BLOCKED | Request format, draft saved, refusal handled. Writing quality not assessed |
| 2 | Content saving | PASS | Persists across restart |
| 3 | Approval | PASS | Unapproved never published; edits remove approval |
| 4 | Scheduling | PASS | Past time refused, future not published early, cancel |
| 5 | LinkedIn sign-in | PASS (stand-in) / live BLOCKED | State check, token encrypted |
| 6 | Publishing | PASS (stand-in) / live BLOCKED | Headers, image upload, rate limit retry, unknown outcome held |
| 7 | Duplicate prevention | PASS | Concurrent runs, repeated text, leads, daily draft |
| 8 | Lead capture | PASS | Website form, Lead Sync mapping (stand-in) |
| 9 | AI lead scoring | PASS (stand-in) / live BLOCKED | Saved with reason; no contact details sent |
| 10 | CRM updates | PASS | Stages, notes, history, validation |
| 11 | Follow-up reminders | PASS | One reminder per day |
| 12 | Email notifications | Outbox PASS; Gmail BLOCKED | No real email sent |
| 13 | Analytics | PASS (stand-in) / live BLOCKED | Missing metrics stay blank; CSV import |
| 14 | Responsiveness | PASS | See browser section |
| 15 | Security | PASS | Login, roles, CSRF header, rate limit, password hashing, path traversal, upload types, spreadsheet formulas, script injection |

**Not tested:** n8n workflow execution (pending), Google Sheets and Drive, Docker, HTTPS deployment, backup restore, `INSTALL.bat` on a clean PC.

**Not a penetration test.** Have one done before exposing the system to the internet.
