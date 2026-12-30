# BinCloud · Self-hosted temporary file sharing

[Русская документация](README.ru.md) · [Project page](https://musabiii.github.io/bincloud/) · [Build and test](https://github.com/musabiii/bincloud/actions/workflows/ci.yml)

Share a group of files with one expiring link or QR code. The first upload creates the link. Add more files later, download everything as a ZIP, or delete the share early. BinCloud runs on your own server with Node.js, SQLite and an optional ClamAV scanner. The interface is in Russian.

**BinCloud — файлообменник для своего сервера.** Временные ссылки без регистрации, QR-коды, скачивание архивом и автоматическое удаление. [Установка и настройка на русском](README.ru.md).

![Upload files, copy a temporary link, show a QR code and return to a share](docs/sharing.gif)

## Quick start

With Git and Docker Compose installed, run

```sh
git clone https://github.com/musabiii/bincloud.git
cd bincloud
docker compose up -d --build
docker compose ps
```

Open [BinCloud](http://127.0.0.1:3000) on the host. The default binding is loopback only. To change it, copy [.env.example](.env.example) to `.env`, edit the values and run `docker compose up -d` again. Use `docker compose up -d --build bincloud` to run the web service alone.

| Service | Internal port | Persistent volume | Contents |
| --- | --- | --- | --- |
| `bincloud` | 3000 | `bincloud-data:/data` | Uploaded files, SQLite, initial admin password |
| `clamav` | 3310, internal only | `signatures:/var/lib/clamav` | ClamAV signatures updated by FreshClam |

Run `docker compose down` to stop the stack and keep its volumes. Keep the data volume private. A single BinCloud process should own it.

## Sharing files

- Choose a lifetime before uploading. The default is **one hour** and **1 GiB per link**. Adding files never extends the original expiry time.
- Cancel an upload to stop the current transfer and clear the queue. Completed files remain available. Once the browser has sent the entire file, you can still cancel the remaining queue.
- Share the URL or scan the locally generated QR code. Recipients can download individual files or a streaming ZIP containing the files available to them.
- To transfer a link between browsers, click **Получить по коду** on the receiving home page. On the owner's device, select **Передать по коду**, enter the six digits and press **Продолжить**. Check both codes match and the intended receiver shows **Запрос получен** before pressing **Передать**. The download page opens automatically. The single-use code lasts two minutes and never transfers ownership.

Each browser profile can wait for one transfer at a time. Each IP can have three active sessions and request ten codes in a rolling minute. Each share allows six code attempts per minute. Codes remain reserved for ten minutes beyond their two-minute lifetime.
- Return to your active shares on the home page in the same browser profile. Owner keys live in local storage on the original site. Clearing site data removes your ability to edit those shares.
- Delete individual files or revoke the entire link. Expired links stop accepting downloads immediately. The cleanup job runs every 30 seconds and on startup. Downloads already in progress may finish.

<details>
<summary>Desktop and mobile screenshots</summary>

![Upload form](docs/upload.png)
![Active shares](docs/mine.png)
![Share owner controls](docs/share.png)
<img src="docs/mobile.png" width="320" alt="Mobile download page">

Screenshots use a test server with a 1 MiB limit.

</details>

## Administration

Visit [the admin panel](http://127.0.0.1:3000/admin). If you did not set `ADMIN_PASSWORD`, get the initial password on the host with

```sh
docker compose exec bincloud cat /data/admin-password.txt
```

Change it in the panel. The new password takes effect immediately and overrides the initial password on restart. The server stores its salted scrypt hash in SQLite.

![Change file size and retention limits, enable ClamAV and manage active shares](docs/admin.gif)

Adjust quotas and retention, review active shares, delete files by removing a share, and inspect detections. Saved limits override environment defaults. Existing shares keep their expiry dates.

### Antivirus

**Scanning is off by default.** Wait for the engine and signature date to appear under ClamAV, then enable scanning and save. This also queues previously unchecked files. Downloads wait for the verdict. Detections delete file contents and appear in a log of up to 500 events. Failed scans retry every minute.

The default scan limit is 100 MiB, configurable up to 1024 MiB. By default, files over the scan limit, failed scans and recognized password-protected archives are blocked when scanning is enabled. Allowing unchecked downloads can expose content the scanner cannot inspect. Keep clamd on a private network. See [clamd.conf](clamd.conf) for the bundled configuration.

## Deployment and configuration

For **Coolify**, choose Docker Compose from Git, use [compose.coolify.yaml](compose.coolify.yaml) at the repository root, and route your HTTPS domain to port 3000 of `bincloud`. This variant bundles the scanner configuration and publishes no host ports. Preserve both volumes. Set `PUBLIC_URL` to the public origin. Adjust proxy upload limits and timeouts for large files. The health endpoint is `GET /config`. A standalone [Dockerfile](Dockerfile) is available for installations with an external scanner.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PUBLIC_URL` | Browser origin | Base URL for links and QR codes. Enables canonical URL and homepage sitemap. |
| `BIND_ADDRESS` / `HOST_PORT` | `127.0.0.1` / `3000` | Compose host interface and port |
| `ADMIN_PASSWORD` | Generated | Initial admin login |
| `TRUSTED_PROXY_HOPS` | 0, Coolify uses 1 | Number of trusted HTTP proxies for IP limits. Only enable behind a fixed proxy chain with direct access blocked. |
| `MAX_MB` / `TOTAL_MB` | `1024` / `20480` | Per-share and server-wide quotas in MiB |
| `DEFAULT_MINUTES` / `MAX_MINUTES` | `60` / `10080` | Default and maximum lifetime |
| `CLAMAV_HOST` / `CLAMAV_PORT` | `127.0.0.1` / `3310` | External clamd endpoint. Compose uses host `clamav`. |

No environment variables are required. For phone access on a private network, bind to the host's LAN address and open that address on both devices.

**Before exposing the service**, configure HTTPS, request limits, log redaction and access controls appropriate for your users. Anyone with access to the site can create a share. Anyone with the URL can download available files. Uploads are stored unencrypted. The app asks crawlers to exclude shared links, downloads and admin pages from indexing. This does not restrict access.

## Local development

Use Node.js 24 or 25. Run `npm ci`, then `npm start`. The Node process listens on all interfaces unless you set `HOST=127.0.0.1`. Set `DATA_DIR` to change the default `data/` directory. For a local scanner alongside Node.js, run `docker compose -f compose.yaml -f compose.local.yaml up -d clamav`.

Run `npm test` for the isolated API and scanner tests. Set `REAL_CLAMAV=1` to use local clamd, `EXPIRY=1` for timed cleanup or `BROWSER_TEST=1` for Chrome tests that regenerate screenshots.
