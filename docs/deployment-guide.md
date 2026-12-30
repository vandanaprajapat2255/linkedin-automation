# Deployment guide (server with Docker)

**Status: the Docker files have not been run or tested** (Docker is not available on the development PC). Test on a fresh server before relying on them.

## Requirements
A Linux server with Docker and Compose, at least 2 GB free RAM, and a domain such as `leads.yourdomain.com` pointing to it. Hosting costs money; choose it yourself.

## Steps
1. Copy the project folder to the server.
2. Run `node scripts/setup.mjs` on any PC with Node, then copy that settings file to `.env` in the project folder on the server. Do not commit it.
3. In `.env` set:
   ```
   APP_URL=https://leads.yourdomain.com
   DOMAIN=leads.yourdomain.com
   TRUST_PROXY=true
   ```
4. `docker compose --profile public up -d --build`
5. Open the domain and create the admin account immediately.
6. n8n is bound to the server's localhost only. Reach it through an SSH tunnel: `ssh -L 5678:localhost:5678 user@server`, then open <http://localhost:5678>.
7. Add `https://leads.yourdomain.com/api/linkedin/callback` to each LinkedIn app.

The proxy publishes the dashboard only, so WF08's n8n webhook is not public; use `/api/public/enquiry`.

## Backups
Run daily:
```
docker compose exec -T db pg_dump -U liai liai | gzip > db-$(date +%F).sql.gz
docker compose cp app:/data/uploads ./uploads-backup
```
Also keep a private copy of `.env` (without `APP_SECRET` the stored LinkedIn tokens cannot be read) and of the `n8n-data` volume. Test a restore occasionally:
`gunzip -c db-DATE.sql.gz | docker compose exec -T db psql -U liai liai` into an empty database.

On a Windows PC: close the app and run `node scripts/backup.mjs`. To restore, copy the backup's `data` folder and `.env` back into `%LOCALAPPDATA%\linkedin-ai`.

## Updating
`git pull` then `docker compose up -d --build`. Database changes apply on start. n8n workflows are imported only the first time.
