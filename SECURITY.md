# Security

If you find a security problem in Stopped Out, write to **stoppedout27@gmail.com**. Please do not open a public issue
for it. We will answer as soon as we can.

What the site does and does not do:

- It never holds a key to a wallet. A stop order is signed by the visitor's own wallet, and the tokens wait at Jupiter.
- API keys stay on the server. Nothing sent to the browser, and nothing in the logs, contains them.
- A visitor's address on the internet is never stored, only a hash of it that changes every day.
- Token names come from strangers and are always shown as plain text.
