# FinanceFlow

A calm, simple budget for you and your family. Each person has a **private personal budget** and can share **family budgets** with a spouse, kids or roommates. Everyone signs in on their own phone, and expenses show up for the others right away.

## Features

- **Personal + family budgets.** Switch between your private budget and any family budgets you belong to.
- **Accounts.** Sign in with Google or email and password, with password reset.
- **Invite links.** Create a family budget and send the link. Your partner signs in and they're in.
- **Real-time sync.** When someone adds an expense, the others get a notification.
- **Settle up.** Shows who owes whom so shared costs split evenly.
- **Dashboard and reports.** Charts, spending insights, budget progress, top places, and spending per person.
- **Statement import.** Upload the CSV your bank or card lets you download. Columns are detected, categories are guessed (and learn from your edits), duplicates and card payments are skipped.
- **Bank and card sync (optional).** Connect accounts through Plaid and transactions arrive on their own.
- **Savings goals.** Track progress and see how much to save each month to hit a date.
- **Installable app.** Add it to your home screen on iPhone or Android. Works offline too.
- **Your data.** Export to JSON or CSV, import backups. No ads, no tracking.

It also works with no account at all. Data then stays on that device only.

## Share it with people (hosting)

This repo is a static site, so GitHub Pages hosts it for free. When the repo is named `<org>.github.io`, the site goes live at `https://<org>.github.io`.

## Turn on accounts (one time, about 5 minutes, free)

Accounts and family sync run on **your own** free Firebase project.

1. Go to <https://console.firebase.google.com> and click **Create a project**. Google Analytics is not needed.
2. **Build → Authentication → Get started**. Enable **Email/Password** and **Google**.
3. **Authentication → Settings → Authorized domains**. Add your site's domain, e.g. `yourorg.github.io`.
4. **Build → Firestore Database → Create database** (production mode). Then open the **Rules** tab, paste the contents of [`firestore.rules`](firestore.rules), and click **Publish**.
5. **Project settings (gear) → Your apps → Web `</>`**. Register an app and copy the `firebaseConfig` object.
6. In `index.html`, replace `const FIREBASE_CONFIG = null;` with your config:

   ```js
   const FIREBASE_CONFIG = {
     apiKey: "…",
     authDomain: "your-project.firebaseapp.com",
     projectId: "your-project",
     appId: "…"
   };
   ```

7. Commit. The site updates within a minute, and everyone who visits can create an account.

> The Firebase web config is not a secret. It's designed to be public. Access to data is enforced by `firestore.rules`: a personal budget is readable only by its owner, and a family budget only by its members. Joining a family budget requires a valid invite code.

## Import a bank or card statement

Works for everyone, with no setup.

1. On your bank's or card's website, find **Download** or **Export** on the activity page and pick **CSV**.
2. In FinanceFlow go to **Transactions → Import statement** and pick the file.
3. Check the preview. The date, description and amount columns are detected for you, including banks that use separate *debit* and *credit* columns. Then click **Import**.

Importing the same file twice won't create duplicates. If you change a transaction's category, later imports from the same merchant use your choice.

## Connect banks and cards (optional)

Automatic syncing uses [Plaid](https://plaid.com), the same service many budgeting apps use. Bank logins happen inside Plaid's own window, so FinanceFlow never sees a password. The access keys Plaid returns are stored where only your server functions can read them (see `plaidItems` in `firestore.rules`).

**What it costs.** You need Firebase's pay-as-you-go **Blaze** plan to run server functions; at family scale this is usually $0 a month. Plaid's sandbox is free for testing. Connecting real banks requires applying for Plaid **Production** access, and Plaid charges per connected account each month (see their pricing page).

**Setup** (after "Turn on accounts" above):

1. Create an account at <https://dashboard.plaid.com>. Under **Developers → Keys**, copy your `client_id` and `secret`.
2. In the Firebase console, upgrade the project to the **Blaze** plan.
3. On your computer, from this folder:

   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use --add            # pick your Firebase project
   firebase functions:secrets:set PLAID_CLIENT_ID
   firebase functions:secrets:set PLAID_SECRET
   cp functions/.env.example functions/.env   # PLAID_ENV=sandbox to start
   cd functions && npm install && cd ..
   firebase deploy --only functions,firestore:rules
   ```

4. In `index.html`, set `const PLAID_ENABLED = true;` and commit.
5. Sign in, go to **Settings → Connected accounts → Connect**. In sandbox mode, pick any bank and log in with `user_good` / `pass_good`.

**Going live with real banks:** get Production access in the Plaid dashboard, set `PLAID_ENV=production` in `functions/.env`, and redeploy functions. Some banks (Chase, Bank of America, Wells Fargo) log in on their own website and send you back. For those, add your site's address (e.g. `https://yourorg.github.io/`) under **Allowed redirect URIs** in the Plaid dashboard, put the same address in `PLAID_REDIRECT_URI`, and redeploy.

Synced transactions land in whichever budget you connected from (personal or family), tagged with the person who connected the account. FinanceFlow syncs when the app opens (at most every 6 hours) and whenever you press **Sync now**. Your own changes to a synced transaction's category, description or person are kept.

## How sharing works

| Thing | Where it lives | Who can see it |
| --- | --- | --- |
| Personal budget | `spaces/p_<uid>` | Only you |
| Family budget | `spaces/<id>` | Its members |
| Transactions & goals | `spaces/<id>/transactions`, `/goals` | Members of that budget |
| Invite code | `invites/<CODE>` | Signed-in users who know the exact code |
| Connected bank (summary) | `spaces/<id>/connections` | Members of that budget |
| Bank access token | `plaidItems/<id>` | Nobody but the server functions |

- Make a new invite code anytime and the old link stops working.
- Anyone can leave a family budget. The owner can remove members.
- People without a phone (like kids) can be added as non-account members, so their spending can still be tracked.

## Install on a phone

- **iPhone:** open the site in Safari, tap **Share → Add to Home Screen**.
- **Android:** open it in Chrome, tap **⋮ → Install app**.

## Run locally

Any static file server works, e.g. `npx serve .`. Open `http://localhost:3000`. Add `localhost` to Firebase's authorized domains if you want to test sign-in locally. It's there by default.
