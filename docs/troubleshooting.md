# Troubleshooting

| Problem | What to do |
|---|---|
| Page does not open | Is the `START.bat` window open? The first start can take over a minute on a busy PC. Close other programs. |
| "Missing secrets" | Run `SETTINGS.bat` once, then start again. |
| "EADDRINUSE" | The app is already running. Close the other window. |
| "AI is not set up" | Add `ANTHROPIC_API_KEY`, restart. |
| "Claude rejected the API key" | Create a new key and check billing credit. |
| LinkedIn "redirect_uri does not match" | The URL in the LinkedIn app must be exactly the one shown in Settings. |
| LinkedIn "unauthorized_scope_error" | The product for that app is not approved yet. |
| LinkedIn 403 when posting | The signed-in person needs Admin or Content admin role on the page. |
| LinkedIn 426 "version not active" | Set a newer `LINKEDIN_VERSION`. |
| No emails | Connect Gmail in WF04 and switch WF04 on. See Automation Workflows in the dashboard. |
| n8n shows 401 from the platform | Run `node scripts/n8n-import.mjs` again (this overwrites workflow edits). |
| Forgot admin password | Close the app, then run `node scripts/reset-password.mjs your@email.com`. It shows a temporary password; change it under Settings. |
| PC is slow | Run without n8n: `node scripts/start.mjs --no-n8n` (no automations). |

The black window shows server errors. The dashboard's **Automation Workflows** and **Settings → activity log** show what ran and what failed.
