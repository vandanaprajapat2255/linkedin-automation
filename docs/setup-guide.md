# Setup guide (no programming needed)

Never paste a key or password into a chat or email. Keys go only into the settings file or n8n's own credential screens.

## 1. Install and start

1. Double-click `INSTALL.bat`. It can take 10 to 20 minutes.
2. Double-click `SETTINGS.bat`. Notepad opens your private settings file. Find `SETUP_CODE=` and copy the value after it.
3. Double-click `START.bat`. Keep the black window open while you use the system.
4. At <http://localhost:4000>, create the admin account using that setup code.

After changing settings, close the black window and run `START.bat` again.

## 2. Turn on the AI (Claude)

This is billed by usage, separately from any Claude chat subscription.

1. Open <https://platform.claude.com/settings/keys> and sign in.
2. Under **Billing**, add credit and set a monthly spend limit.
3. Click **Create Key** and copy it.
4. In the settings file, paste it after `ANTHROPIC_API_KEY=`. Save.

(Technical alternative: `ant auth login`, with the ant CLI from <https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart>, then add `ANTHROPIC_PROFILE=default` to the settings file. If Claude Code says its own `/login` is expiring or has ended, run `/login` before going on, or it can switch to this sign-in without asking, which sends this conversation to your Console organization and bills it.)

**Cost:** the default `AI_MODEL=claude-opus-5-6` writes best ($4 per million input tokens, $20 per million output). `claude-sonnet-5-6` is about half that; `claude-haiku-5-5` is far cheaper with simpler writing.

## 3. Connect LinkedIn

You must be an admin of the company page. LinkedIn requires **separate apps** and reviews some of them.

### 3a. Company page posting and analytics (needs LinkedIn approval)

1. Open <https://www.linkedin.com/developers/apps/new>. Name the app, choose your company page, upload the logo, click **Create app**.
2. On **Settings**, click **Verify** and approve the link as page admin.
3. On **Products**, request **Community Management API** (it must be the only product on this app) and complete the form.
4. After approval, open **Auth**. Under *Authorized redirect URLs* add `http://localhost:4000/api/linkedin/callback`.
5. Copy **Client ID** to `LINKEDIN_ORG_CLIENT_ID=` and **Client Secret** to `LINKEDIN_ORG_CLIENT_SECRET=`.
6. Open your page admin view. The number in `linkedin.com/company/NUMBER/admin` goes in `LINKEDIN_ORGANIZATION_ID=`.

### 3b. Personal profile posting (instant, no review)

1. Create a second app. Add products **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**.
2. Add the same redirect URL, then copy the keys to `LINKEDIN_MEMBER_CLIENT_ID=` and `LINKEDIN_MEMBER_CLIENT_SECRET=`.

### 3c. Lead Gen Forms (needs LinkedIn approval)

1. Create a third app and request **Lead Sync API**.
2. Copy its keys to `LINKEDIN_LEADS_CLIENT_ID=` and `LINKEDIN_LEADS_CLIENT_SECRET=`.
3. For forms used in ads, put the ad account number in `LINKEDIN_SPONSORED_ACCOUNT_ID=`.

Then restart, open **Settings** in the dashboard and click **Connect** for each. LinkedIn sign-ins last about 60 days; reconnect when Settings says so.

If LinkedIn rejects the `http://localhost` redirect for your app, deploy with HTTPS (deployment guide) and register that address.

## 4. Connect Google (email, Sheets, Drive)

1. Open <http://localhost:5678> and create the n8n owner account.
2. Open <https://console.cloud.google.com/projectcreate> and create a project.
3. In **APIs & Services → Library**, enable **Gmail API**, **Google Sheets API** and **Google Drive API**.
4. **APIs & Services → OAuth consent screen**: fill in the app name and your email. With a Google Workspace address choose *Internal*.
5. In n8n, open workflow **WF04**, double-click **Send with Gmail**, choose **Create new credential**, and copy the *OAuth Redirect URL* shown.
6. In Google **Credentials → Create credentials → OAuth client ID → Web application**, paste that URL under *Authorised redirect URIs*.
7. Copy the Google Client ID and Secret into the n8n credential form and click **Sign in with Google**.
8. Repeat the credential step in **WF10** (Sheets) and **WF17** (Drive), using the same Client ID and Secret.

**Sheet for leads:** create a Google Sheet, rename the tab to `Leads`, and put these headings in row 1:

`id, contact_name, company_name, email, phone, job_title, website, industry, source, service, requirement, budget, timeline, created_at, status, score, score_reason, follow_up_date, assigned_name, meeting_at, meeting_status, quotation_status, quotation_amount`

In WF10 replace `REPLACE_WITH_SPREADSHEET_ID` with the long ID from the sheet's address. In WF17 replace `REPLACE_WITH_DRIVE_FOLDER_ID` with the ID from your Drive folder's address.

## 5. Switch on automations

In n8n open each workflow you want and turn on **Active** (or **Publish**). Suggested order:

1. WF04 (emails). WF15 (error alerts) needs no switch: it runs by itself when another workflow fails, and n8n will not let it be activated
2. WF05, WF06 (publishing, after LinkedIn is connected)
3. WF09, WF11 (lead scoring, reminders)
4. WF01, WF02, WF03 (AI content, once you are happy with cost)
5. The rest as their accounts are connected

Automations run only while this PC is on and `START.bat` is running. For round-the-clock operation use a server.
