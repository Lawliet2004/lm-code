# Deployment

You need one server program, one PostgreSQL database (15 or newer) and a TLS
proxy. Nothing depends on an LM Code cloud service, and the server sends no
telemetry.

| Situation | Use |
| --- | --- |
| Try it, develop | [Local](#local) |
| One server, small company | [Compose](#compose) |
| High availability, private cloud | [Kubernetes](#kubernetes) |
| No internet access | [Offline](#without-internet-access) |

Starting sizes: 2 CPU cores and 4 GB memory for up to a few hundred people,
with 20 GB storage for the database. These are estimates and have not been
load-tested. Watch `/metrics` and the database.

## Local

```bash
docker run -d --name lmcode-db -e POSTGRES_PASSWORD=local -p 127.0.0.1:5432:5432 postgres:18
docker exec lmcode-db psql -U postgres -c "CREATE ROLE lmcode LOGIN PASSWORD 'local'" -c "CREATE DATABASE lmcode OWNER lmcode"

npm ci && npm run build:console
cd enterprise && cargo build
export DATABASE_URL=postgres://lmcode:local@127.0.0.1/lmcode
export LMCODE_PUBLIC_URL=http://127.0.0.1:8787 LMCODE_CONSOLE_DIR=$PWD/admin/dist
export LMCODE_MASTER_KEY=$(target/debug/lmcode-enterprise-server generate-key)   # keep it
target/debug/lmcode-enterprise-server migrate
target/debug/lmcode-enterprise-server create-organization acme "Acme" you@example.com
target/debug/lmcode-enterprise-server serve
```

Open `http://127.0.0.1:8787`, enter `acme` and the setup code. In the desktop
app, open **Settings → Organization**, enter
`http://127.0.0.1:8787` and `acme`, and use the code of an invitation.

## Compose

```bash
docker build -f enterprise/Dockerfile -t lmcode-enterprise-server:0.1.0 .
cd enterprise/deploy
./setup.sh ai.example.com        # creates secrets/ and .env
# put your certificate in certs/tls.crt and certs/tls.key
docker compose up -d --wait
docker compose exec server lmcode-enterprise-server create-organization acme "Acme" you@example.com
```

`setup.sh <host> internal` uses a certificate from a local authority for a
trial. `setup.sh <host> public` gets one from a public ACME authority, which
needs a public address and port 443 reachable from the internet.

The database network has no route to other networks. The server runs as an
ordinary user with a read-only file system. Containers read secrets from files
in `secrets/`, a folder that only you can open.

## Kubernetes

```bash
cd enterprise/deploy/kubernetes
cp -r example acme                       # change host, image and storage
./create-secrets.sh lmcode               # or use your secret manager
kubectl -n lmcode create secret tls lmcode-tls --cert=tls.crt --key=tls.key
kubectl apply -k acme
kubectl -n lmcode rollout status deployment/lmcode-server
kubectl -n lmcode exec deploy/lmcode-server -- lmcode-enterprise-server create-organization acme "Acme" you@example.com
```

- The base runs two servers, a disruption budget and a network policy.
- `components/postgres` is one database server in the cluster. For high
  availability, use your managed or replicated PostgreSQL: remove the component
  and put its address into the secret `lmcode-server`.
- `components/backup` writes a daily dump to a volume.
- Limit the network policy to your ingress controller. The server trusts the
  client address that the proxy reports.
- Background jobs run in every pod and share work through database locks. To
  separate them, set `LMCODE_RUN_JOBS=false` on some pods.

## Without internet access

On a computer with internet access:

```bash
docker build -f enterprise/Dockerfile -t lmcode-enterprise-server:0.1.0 .
enterprise/deploy/offline-bundle.sh lmcode-offline.tar
```

Copy the file, then on the server:

```bash
tar xf lmcode-offline.tar && cd lmcode-enterprise
./install.sh && ./setup.sh ai.example.internal
docker compose up -d --wait
```

For Kubernetes, load `images.tar.gz` into your registry. To build inside a
restricted network, pass your mirrors as `NODE_IMAGE`, `RUST_IMAGE` and
`RUNTIME_IMAGE`, and configure npm and Cargo for your registries.

Devices without a network get their policy as a file. See the
[administration guide](ENTERPRISE_ADMIN_GUIDE.md#manage-devices-with-a-file).

## Settings

Every variable also has a `_FILE` form that names a file with the value.

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | required | An ordinary role that owns the database. For TLS add `?sslmode=verify-full&sslrootcert=/certs/ca.pem` |
| `LMCODE_PUBLIC_URL` | required | The address people use. Must be HTTPS, except for this computer |
| `LMCODE_MASTER_KEY` | required | 32 bytes in Base64, from `generate-key` |
| `LMCODE_MASTER_KEY_PREVIOUS` | | Only during a key change |
| `LMCODE_LISTEN` | `127.0.0.1:8787` | |
| `LMCODE_CONSOLE_DIR` | | Folder of the console. Set in the image |
| `LMCODE_DATA_DIR` | temporary folder | Temporary Git clones |
| `LMCODE_DATABASE_CONNECTIONS` | 20 | For each server process |
| `LMCODE_TRUST_PROXY` | `false` | Use the last address in `X-Forwarded-For`. Only behind your own proxy |
| `LMCODE_OUTBOUND` | `public` | `internal` allows only the hosts below |
| `LMCODE_INTERNAL_HOSTS` | | Hosts on private networks the server may contact, with commas |
| `LMCODE_RUN_JOBS` | `true` | |
| `LMCODE_METRICS_TOKEN` | | At least 32 characters. Without it `/metrics` is closed |
| `LMCODE_PLATFORM_TOKEN` | | Allows creating organizations through the API |
| `LMCODE_LOG`, `LMCODE_LOG_FORMAT` | `info`, JSON | `text` for people |
| `LMCODE_ALLOW_PRIVILEGED_DB_ROLE` | `false` | Local development only. Removes the second barrier between tenants |
| `SSL_CERT_FILE` | system | Certificates of your internal authority |

## Outgoing connections

The server contacts only what you configure:

| Target | When | Turn off |
| --- | --- | --- |
| Identity provider | Sign-in | Do not add a connection |
| AI providers | Gateway, health checks, embeddings | Do not add a provider |
| Knowledge sources | Updates | Do not add a source |
| Webhooks, Splunk | Events | Do not add a destination |
| ACME authority | Only the proxy, with `setup.sh … public` | Use your own certificate |

`LMCODE_OUTBOUND=internal` refuses every host that is not listed. The server
refuses private addresses that are not listed, follows no redirects and checks
the address it really connects to.

## Operation

**Health.** `/healthz` says that the process runs. `/readyz` also needs a
migrated database. `/metrics` has the Prometheus format and needs the token as
`Authorization: Bearer`.

**Logs** are JSON lines on the error output, without bodies, tokens or queries.

**Shutdown.** On SIGTERM the server stops accepting requests and gives open
ones 25 seconds.

### Backup and restore

```bash
./backup.sh /srv/backups        # checked and with a checksum
./restore.sh /srv/backups/lmcode-….dump --replace
```

Keep a copy in another place. Store `secrets/master_key` separately from the
backups: with both, someone can read the stored credentials. **Without the
key, a backup is of little use**: credentials, signing keys and shared content
cannot be opened, and devices must join again.

A restore goes back in time. Devices refuse a policy that is older than the
one they have, so publish the policy again afterwards.

For less data loss than one day, use the archiving of PostgreSQL
(`archive_mode`) or a managed database with point-in-time recovery. Practise a
restore before you need it.

### Upgrade

1. Read the notes of the release and make a backup.
2. Build or load the new image and set `LMCODE_IMAGE`.
3. `docker compose up -d --wait`, or change the image in your overlay. The
   migration runs first. Several servers can start at once.

**Go back.** Migrations only move forward. The old program does not start with a
newer database, so go back by restoring the backup and starting the old image.

### Change the master key

1. Set the old key as `LMCODE_MASTER_KEY_PREVIOUS` and the new one as
   `LMCODE_MASTER_KEY`, and restart.
2. Run `lmcode-enterprise-server reencrypt`.
3. Remove `LMCODE_MASTER_KEY_PREVIOUS` and restart.

The server does not start with a key that cannot open its data. The key that
signs policies is separate: change it with **Deployment → Replace signing key**.

### Disaster recovery

| Loss | Do |
| --- | --- |
| Server | Install it with the saved `secrets/` and `.env`, then restore the backup |
| Database | Restore the backup, publish the policies again |
| Master key | Restore the key. If it is gone, create a new organization. Devices join again |
| Identity provider | `recover <organization> <owner's email>` prints a code for an owner |
| Server not reachable | Devices keep working under their stored policy until it is too old |

## Troubleshooting

| Message or symptom | Cause |
| --- | --- |
| "The database is not up to date" | Run `migrate` |
| "the database role is a superuser …" | Use an ordinary role. See `create-role.sh` |
| "LMCODE_MASTER_KEY does not open the stored data" | The key belongs to another database |
| "LMCODE_PUBLIC_URL must use https" | Use the address of the proxy |
| Sign-in returns to the start with an error | The page names the reason. The redirect address must be exactly `<public address>/v1/auth/oidc/callback` |
| "This server is not allowed to contact that host" | Add its host to `LMCODE_INTERNAL_HOSTS` |
| Certificate errors for internal services | Set `SSL_CERT_FILE`, in Compose `LMCODE_CA_FILE=/certs/ca.pem` |
| Answers arrive all at once | A proxy collects them. Turn its buffering off |
| Everybody shares one rate limit | Set `LMCODE_TRUST_PROXY=true` behind your proxy |
