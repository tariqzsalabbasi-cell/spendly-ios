# Spendly (iPhone)

A simple spending app for iPhone. Bank SMS are forwarded by an iPhone Shortcut to a Google Sheet; the app (a web app added to the Home Screen) reads the sheet.

- **Month** runs salary to salary (the 27th, or the Thursday before if the 27th is a Friday or Saturday).
- **Spent this month**, **left from salary** and **savings accounts**.
- **Budgets** for Personal, My son and Travel. Spending goes into a category by the account it comes from (set in Settings).
- **Monthly checklist**: ticks itself when a transfer of the same amount arrives.
- Banks read: BBK (account + debit card), NBK (credit card), ila. Other wordings are read on a best-effort basis; anything not understood is kept in the sheet's **Unread SMS** tab.

## Pieces

| Piece | Where |
|---|---|
| App | GitHub Pages (this repo) |
| Data | Google Sheet "Spendly iPhone" |
| API | Apps Script attached to that sheet (`apps-script/Code.gs`) |
| SMS forwarding | iPhone Shortcuts automation, one per bank |

## iPhone Shortcut (one per bank sender)

Shortcuts › Automation › **+** › **Message**
1. **Sender**: the bank (e.g. BBK). Leave "Message contains" empty.
2. Choose **Run Immediately** (and turn off "Notify When Run").
3. Action: **Get Contents of URL**
   - URL: the API link
   - Method: **POST**
   - Request Body: **JSON**, with three text fields:
     - `token` = the key
     - `action` = `sms`
     - `sender` = *Shortcut Input › Sender*
     - `text` = *Shortcut Input › Content*

Repeat for NBK and ila (or add all senders in one automation if iOS allows).

## Tests

```
node tests/parse.test.js
node tests/logic.test.js
```
