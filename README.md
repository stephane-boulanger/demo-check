# Demo Check

![A page that looks fine on a laptop and is cut off on a phone](docs/share.png)

**Your demo works on your laptop. What does the first visitor see?**

Demo Check is a skill for coding agents. Give it a link. A script opens the page in the Chrome and Safari engines, at phone
and laptop size. Then your agent uses it like a visitor and tells you: **ready to share**, or **fix first**.

```text
> Use demo-check on https://my-demo.example before I share it
```

I wrote it after checking seven of my own demos by hand. The script then found four things I had missed: three pages with no
picture when shared, and one shop link that answers 404 while it looks fine.

## Install

```bash
npx skills add stephane-boulanger/demo-check
npm install --save-dev playwright && npx playwright install chromium webkit
```

Or copy `skills/demo-check` into the skills folder of your agent. No API key: it runs inside the agent you already use.

## What it looks for

| Code measures | The agent judges |
|---|---|
| Script errors, failed requests, broken images | Is the purpose clear from the first screen? |
| Sideways scroll, on phone and laptop | Does the main button do its job? |
| Small fields that make Safari zoom on iPhone | What happens after a wrong answer or an empty field? |
| Dead links, missing share image or title | Is anything cut, hidden or overlapping? |

From a copy of this repository, the script also works alone, for example in CI. It exits with 1 when it finds something:

```bash
node skills/demo-check/scripts/check.js https://my-demo.example report
```

## Does it work?

One test page has seven planted problems: the script finds all seven. Clean pages, slow pages and
pages with hidden overflow are tested too, to avoid false alarms. Run it with
`npm install && npx playwright install webkit chromium && npm test`.

It uses an emulated phone, so keep a real one for the last look.

MIT © Stéphane Boulanger
