# API and integrations guide

## LinkedIn (official APIs only, version 202611)

| Feature | Endpoint | Permission |
|---|---|---|
| Company post | `POST /rest/posts` | `w_organization_social` |
| Personal post | `POST /rest/posts` | `w_member_social` |
| Image / carousel upload | `/rest/images`, `/rest/documents` | same as posting |
| Share, follower and page statistics | `/rest/organizationalEntityShareStatistics`, `/rest/networkSizes`, `/rest/organizationPageStatistics` | `rw_organization_admin` |
| Lead forms | `/rest/leadFormResponses`, `/rest/leadForms` | `r_marketing_leadgen_automation` |

LinkedIn retires each version after about a year. Update `LINKEDIN_VERSION` at least twice a year and check the release notes. Scope lists can be overridden with `LINKEDIN_ORG_SCOPES`, `LINKEDIN_MEMBER_SCOPES` and `LINKEDIN_LEADS_SCOPES`.

## Website enquiry form

The website must reach the platform over HTTPS, so this needs a deployed server (not your PC). Endpoint: `POST https://YOUR-SERVER/api/public/enquiry`. Set `WEBSITE_ORIGIN` to your exact website address.

```html
<form id="enquiry">
  <input name="name" required placeholder="Name">
  <input name="email" type="email" required placeholder="Business email">
  <input name="phone" placeholder="Phone (optional)">
  <input name="company" placeholder="Company">
  <textarea name="message" required placeholder="What do you need?"></textarea>
  <input name="company_url_confirm" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px">
  <label><input type="checkbox" required> I agree to be contacted about my enquiry.</label>
  <button>Send</button>
</form>
<script>
document.getElementById('enquiry').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('https://YOUR-SERVER/api/public/enquiry', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(new FormData(e.target)))
  });
  alert(res.ok ? 'Thank you. We will be in touch.' : 'Could not send. Please email info@innovativeais.com');
  if (res.ok) e.target.reset();
});
</script>
```

Fields: `name`, `email` or `phone`, `message`, and optionally `company`, `job_title`, `website`, `industry`, `service`, `budget`, `timeline`. Limit: 5 submissions per 10 minutes per visitor.

Alternative: WF08 offers an n8n webhook at `/webhook/website-enquiry` for server-to-server form tools.

## Automation endpoints

`POST /api/auto/*` with header `X-Service-Token` (value of `SERVICE_TOKEN`). Used only by n8n. See [workflows](../n8n/documentation/workflows.md).
