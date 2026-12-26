# Resonance: OS Warfare – online server

Runs the lobbies, online matches, friends, chat, sign-in and cloud saves for the Android game.

## Put it online with Render

1. Put these files in a GitHub repository. `server.js` and `render.yaml` must be at the top level.
2. In Render choose **New**, then **Blueprint**, pick the repository and approve. This creates the server and its database on free plans.
3. When it says **Live**, open the server's address (for example `https://resonance-server.onrender.com`) in a browser **on the phone that has the game**, and tap **Connect my game to this server**. For the public release, build that address into the game instead (`www/config.js`).

Free plans have two limits. The server falls asleep after 15 minutes without players and takes about a minute to wake. The free database is deleted 30 days after it is created, with every online profile in it, unless you move it to a paid plan first.

## Accounts

Players create a username and password in the game, so everything online works without any keys. They can connect Google, Facebook or X to the same profile later.

## Optional: turn on the sign-in buttons

Each button starts working when its two keys are set under **Environment** on the server's page in Render. Never put these keys in the repository or in the game.

| Button | Where to create the app | Address to register there | Keys to set |
|---|---|---|---|
| Google | console.cloud.google.com, Google Auth Platform, Clients, type **Web application** | `https://YOUR-SERVER/auth/google/callback` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Facebook | developers.facebook.com, new app with Facebook Login | `https://YOUR-SERVER/auth/facebook/callback` | `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` |
| X | developer.x.com, app with OAuth 2.0, type **Web App** | `https://YOUR-SERVER/auth/x/callback` | `X_CLIENT_ID`, `X_CLIENT_SECRET` |

Use type *Web application* for Google, not *Android*: the sign-in page opens in the phone's browser and this server finishes it. X charges for API use, so its developer account needs credit.

Google and Facebook ask for these two pages before an app can go public:

- Privacy policy: `https://YOUR-SERVER/privacy`
- Account deletion: `https://YOUR-SERVER/delete-account`

Set `CONTACT_EMAIL` so the privacy page shows how to reach you.

## Reports from players

Reports are stored in the database table `kv` with keys that start with `rep:`.

## Tests

`npm install` and then `npm test`.
