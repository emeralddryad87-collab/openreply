# DM triage

Handles the inbound DMs that no campaign keyword claimed.

| The sender wrote | What happens |
|---|---|
| "no questions", "all clear", "got it" (沒問題, 都很清楚, 都理解, 了解, …) | a sign-off line. The owner's own: 好的 如果有任何問題都歡迎來問我~ |
| "thanks" (謝謝, thanks, …) | a thanks line. The owner's own: 不用客氣~ 有問題都可以問我 — or just 不用客氣~ when a line that already invited questions went out in the last ten minutes |
| a campaign keyword, or a plain request for it (PDF, 外掛, 請問外掛呢？) | no link: the person is asked to leave that comment under the reel, with the reel's address — 麻煩你到這支影片下面留言「PDF」 就會自動收到連結了 — and the comment then gets the campaign's own reply, follow check included (his rule, 12-04: 叫他去留言去拿). Handled before triage, in `lib/triage/keyword-dm.ts`, for anyone, and logged as a triage turn of kind `keyword`. Once a day per person and campaign; a second ask the same day is handled like any other message. "外掛打不開" is not a request and goes on to triage, and neither is "我留言了 PDF": they did comment, and the link never came. A campaign whose own "also reply to DMs" toggle is on still answers its keywords itself. |
| "I never got the link", "there is no button", "I cannot see it on my computer" (沒收到, 沒有按鈕, 找不到連結, 電腦看不到連結, …), or "I followed you" typed instead of tapping the button (已追蹤, 您好! 我已追蹤, …) | the link of their latest running campaign is sent again, as plain text. Someone already talked with — the owner, or the bot about anything but getting the link, replied to them before — or already sent a link by button, re-send or offer, simply gets it (his rule, 12-04). Anyone else: a confirmed follower gets the link; anyone else is asked, in text, to follow and to type 已追蹤, which then gets it. Someone who has said they are in Hong Kong gets the Google Docs copy instead (next row). Once a day per person and campaign; a second time goes to the owner. The owner is told of every re-send (his rule, 11-26). |
| "my link will not open", however it is said (連結打不開, 開唔到, 看不到, 無法使用 Claude, 地區不能用, 香港／澳門用不到 Claude, Unavailable, unsupported country), or a screenshot of a page that will not open | the Google Docs copy of the newest link sent to them, at once, behind 這是 Google 文件版 香港也打得開～, when that page has one: nobody is asked where they are, Hong Kong and Macau alike (his rule, 12-18). Copy already sent: how to open it in Safari or Chrome, then the owner. No copy: the link again. See "A link that will not open". |
| a bare acknowledgement (可以, 好的, ok, 👍) | the same sign-off line: it is nearly always the answer to "does that make sense?" |
| "not hard", "will try later" (不會, 還好, 等下才試試, 還沒試) | the same sign-off line |
| "I do not get it", "it is hard" (不知道如何使用, 看不懂, 覺得難), with no word about which part | asked which step, and for a screenshot. The owner's own: 請問你是哪一步卡住了呢？可以截圖給我看嘛？ Still stuck after that: the owner is notified. |
| new to AI tools and asks where to begin | told where to start. The owner's own: 你可以先想一下你現在目前遇到最麻煩可是又最繁雜的手頭工作… |
| asks whether it can be done on a phone | told it takes a computer. The owner's own: 這個要用電腦才能做 手機目前沒辦法～ |
| their Claude quota keeps running out | an offer: 我有做過省額度的教學 如果要的話我可以把連結傳給你～ A yes sends the link of the quota tutorial's campaign (`QUOTA_TUTORIAL_PAGE_KEY`) as text, with no follow check: someone who was offered a link is never told to follow first (his rule, 12-04). Not offered to someone who already holds that page, or when its campaign is not running: the owner is notified instead. |
| wants to learn a topic, asks whether there is a tutorial on one, asks to be taught (可以教我影片剪輯嗎, 可以出一集教 Gemini 嗎) | the model is given the list of tutorials the owner can send right now and offers the one that fits (我有做過剪片的教學哦，要的話我把連結傳給你～). It never claims a tutorial that is not on the list and never recommends a tool he has not taught. The person's "yes" sends them that tutorial's link, as text and with no follow check (his rule, 12-04), however the yes is said: a list settles the plain ones, and the model reads the rest (see "A yes, however it is said"). The owner is told of every one of these (his rule, 11-26). |
| a picture | the model looks at it — a screenshot of what went wrong is usually the whole question — and the message is answered like any other the page does not settle. The notice says what the picture showed. Sent with a line of text, the two are answered as one. |
| a video, a voice note or a file | no reply; the owner is notified (the model cannot open these) |
| the other account's own auto-reply (an away message, a bot menu, "此為系統自動訊息") | nothing: no reply and no notice. It is still written to the log. |
| a question the page they were sent, or one of the owner's standing answers, settles | an answer in one sentence, written from those only, sent as it is (no "（自動回覆）" tag) |
| "is this an AI?" / "is this the real person?" | always told yes, and asked whether they want the owner. The owner's own: 是的 這是 AI 自動回覆～你是想找本人嗎？ A yes hands the conversation to the owner; a no gets the sign-off line. Asked again within ten minutes, the line is not repeated: whatever else that message asks goes to the owner. |
| asks for the owner in person | the owner is notified, and the person is told so. The owner's own: 好的 已經幫你轉給本人了～ Nothing more is sent to that person for 24 hours. |
| anything else the page does not answer: how a tool works, what an error means, small talk | the model answers it, in the owner's voice, when it is sure, and the owner is told what was said (his rule, 11-29; see "What the page does not answer") |
| asks about the owner's paid service: a course, coaching, consulting, how to sign up, what it costs | answered from his script, one step at a time, when he has filed one, and he is told of every step (his rule, 12-07; see "The owner's paid service"). With no script on file: no reply; the owner is notified. |
| collaboration, prices, a favour asked of him, a complaint, anything the model is not sure of | no reply; the owner is notified |

What each of these lines says is fixed: the owner decided it, and it is written
in his reply guide with the sentence he would use. Its words are not. In 全開
(and 試跑) the model writes the line for the message at hand, in his voice and
in the person's language (`lib/triage/wording.ts`), and the line is checked
before it is sent: it must still say what the kind requires (a disclosure says
"AI" and asks about the owner, an offer offers the link) and may not carry an
address, a number, simplified characters, or a question where none belongs. A
line that fails, a model that fails, 只開固定回覆, no model at all: the owner's
own sentence goes out (`lib/triage/config.ts`), and the log says why. A kind of
line is said to a person once a day, whatever its words were.

The answer to a question is model-written too, from the person's page and the
guide. What neither settles goes to a second request (`lib/triage/reply.ts`),
which may lean on what the model knows and decides first whether the message
is the owner's.

The owner's side of every reply is written down in one file, the reply guide
(`lib/triage/reply-guide.md`), and the model is given it with every request:

- how the owner talks (how long, how he addresses people, which language,
  lines he has sent);
- what each fixed situation calls for, with his own sentence for it;
- his standing answers: the handful of questions people ask most that no page
  answers (does the free plan work, is Pro enough, Windows or Mac, what Claude
  Code is, …), each with the reply he approved. They are the only thing the
  model may say on those subjects;
- how far the model may go on what the page does not answer;
- what only he answers (collaborations, prices, his courses, favours).

Each request is sent the sections it needs, not the whole file.

The last section of the file is notes for whoever maintains it (where each fact
was checked) and is not sent to the model. To change anything, edit the
Markdown and run `npm run guide`: the worker reads the generated module next to
it, and a test fails if the two differ. An address written in the guide may be
sent in a reply, like an address on a page. The repository is public, so
nothing private belongs in the guide.

Every kind is recognised two ways. A phrase list catches the common wordings
without calling a model, in every mode. In 全開 and 試跑 the model also
recognises wordings the list does not know ("目前沒有什麼問題喔，都清楚"). The
request that sorts a message only chooses the kind; a sign-off that is long or
asks anything still goes to the owner.

It is off for every account until it is switched on, and while it is off the app
sends exactly what it sent before.

## A short wait, and the conversation so far

A typed message is not answered the instant it arrives. The worker claims it
and comes back after `TRIAGE_REPLY_DELAY_SECONDS` (default 5; 0 answers at
once). Messages the same person sends inside that wait are answered together,
once, by the turn of the last one: the earlier rows are logged as `MERGED`, and
the model reads all of it as one message, a line each. The other account's
away message, if one lands in between, is set aside on its own. Button taps
and the first DM after a comment are not held back.

A picture, a video, a voice note or a file waits longer, twenty seconds
(`ATTACHMENT_REPLY_DELAY_SECONDS`): the words about it are still being typed.
Those words are answered together with it as soon as their own, shorter wait
is over. (11-29: a screenshot and the question under it came ten seconds
apart, and each got an answer.)

People say one thing in several messages, and five seconds does not catch all
of them. So a turn also gives way (the owner's rule, 11-30: every line is read
before anything is answered). Right after each slow step (the model sorting
the message, writing a line or a reply, reading an answer) the turn looks
whether the same person has written again. If so it sends nothing, records
nothing and tells nobody: its messages stay waiting, and the turn of the
newest message reads all of them and answers once. The earlier rows are
therefore marked `MERGED` when a turn is over, not when it begins. A turn that
has already told the owner something finishes what it began, and a message
handled on the spot (wait switched off) never gives way, since no later turn
would come back for it. The cost is the model's work on a turn that gives way;
the gain is that "GG", "我在香港" and "看不到Claude", sent eight seconds apart,
are read as the one message they are.

The model is shown the earlier turns of the day: what the person wrote, and
what actually went out in reply (automatic replies and drafts the owner sent;
not what the owner typed by hand, which this app never sees). That is what lets
it read "the 600 one" as the rest of a question about plans, and what keeps a
sign-off from closing a question nobody answered.

Follow prompts go out as words, with no button (2026-12-27). Since 2026-12-26
Instagram refuses this account's button messages to people who do not follow
it: "Service temporarily unavailable", code 2 / 1545133. The refusal still uses
up the comment's only private reply, so the person finds an empty thread, and
every later try answers "invalid for a private reply" (100 / 2534025). The
prompt therefore asks them to type 已追蹤 (`followPromptAsText`). That answer,
the campaign's keyword typed again, a bare "ok", or any short reply that asks
nothing and denies nothing ("Done", "有": 2026-12-28) is taken as the tap: the
worker checks the follow and sends the link as text, without telling the owner
(`answerTextPrompt` in `lib/queue/dm-worker.ts`). Someone whose message never
arrived can type the same words, and counts as a campaign contact for
everything else they write.

The people whose message was refused before that change cannot be sent
anything: their comment's private reply is used up. They get one public reply
under their comment instead, asking them to write in
(`processRescueReply`, queued by hand as `process-rescue-reply` jobs a few an
hour). It names no link and no keyword, and says nothing about following:
whatever they write next is taken as the request and goes through the follow
check. Each row is answered
once; nobody who has their link or is already being asked in a message gets
one; the first refusal by Instagram calls off the rest and tells the owner.
Remove any waiting `process-rescue-reply` jobs before rolling the worker back:
an older worker would take them for comments.

One answer brings every link the person is waiting for (2026-12-28). A prompt
sent as words has no button under it, so what people found to press was the
button of an older campaign further up the chat, and they were sent that
campaign's link instead of the one they had just asked for. The worker now
keeps, per person, the campaigns they asked for and hold no link to
(`addWaiting`: a follow prompt sent, or one Instagram would not take on its
last try). A real tap on another campaign's button is answered with the newest
of those (`processPostback`), and a second tap on the same button within a
quarter of an hour brings the same thing again. After the campaign a tap or a
typed 已追蹤 answered, the others waited for go out as `chained` sends a few
seconds apart, five at most, with one follow-up question for the lot; a
chained send says nothing to someone who turns out not to follow. A tap by
someone who waits for nothing sends the button's own campaign, as before.

"These four plugins", with no tutorial named, is a page the person holds
(2026-12-28). The models are told to read it as one of the pages they were
sent (the one whose title fits, else the newest) and not to ask which video is
meant. For that the pages have to be there: someone sent more than three
campaigns has the four newest pages read, from up to twelve messages back
(`loadPageSources`), where it used to be the two newest of the last three.
A campaign whose page was never filed (`scripts/triage-sync-pages.ts`) still
leaves the model with nothing to read: file the page when the campaign starts.

A link written out in words can be refused where the card is not
(2026-12-28). Eleven links sent as words within three minutes, on top of the
usual traffic, were followed by "we limit how often you can post, comment or
do other things" (368) on every later link sent as words; the same links on a
button card, follow prompts and plain replies went on being delivered. The
worker notes such an answer for twelve hours (`markTextLinkLimited`), tells
the owner once, and sends the card in that time, also where words were asked
for; a refused card is then not retried as words. Sending by hand: one message
every two minutes at most, counting the follow-ups those messages bring.

A reply written by triage with a link in it (the Google Docs copy for someone
whose link will not open, the form in the course script) is covered the same
way since 2026-12-29: on 12-28 such a copy was refused with 368 and never
arrived. Refused, or inside the twelve hours, its words go on a card and each
link on a button (`asCard` in `link-card.ts`; up to three links and 640
characters, otherwise it stays words); the log keeps the reply as written, so
"was the copy sent" still finds it. A link to someone who has not followed
is not part of this: they are sent the request to follow, which has no link.

Two rules about sign-off lines follow from the same idea and need no model:

- While a question of the same person is still waiting for the owner (handed
  over in the last 30 minutes), a "thanks" or "ok" gets no line at all. It
  stops waiting once something has been said to the person after it: on 11-29
  a question was handed over twice and then answered, and the thank-you that
  followed got nothing.
- "Feel free to ask" is not said twice in a row: see the thanks row above.
- A thank-you is not met with silence because the sign-off line has been said
  already (12-02: "我先尝试看看" and "谢谢你" half a minute after that line got
  nothing). A message that signs off and thanks gets the thanks line then,
  which is itself said once a day, so two polite people still cannot loop.

## The switch

**Settings → 私訊自動分類.** One mode per Instagram account, stored in the
database (`TriageSetting`), changeable by workspace owners and admins. A change
takes effect within about 15 seconds; no redeploy.

| Mode | Sends fixed replies | Sends page answers | Notifies the owner | Drafts a reply for the owner |
|---|---|---|---|---|
| 關閉 `off` (default) | no | no | no | no |
| 試跑 `dry_run` | no, logged only | no, logged only | yes | no |
| 只開固定回覆 `canned` | yes | no (the owner is notified instead) | yes | no |
| 全開 `full` | yes | yes | yes | yes |

Roll out in that order. The same panel shows what to check between steps:

- whether the worker has a model key and a notification channel, and whether a
  test notice actually arrived;
- whether the buttons under a notice are being heard;
- how many pages the model can answer from;
- when a hand-typed reply from the owner was last noticed — reply to any DM by
  hand and this must update, otherwise the "owner is replying" guard is blind;
- the last 24 hours of decisions and the latest 20 messages with what was (or
  would have been) sent.

`npx tsx scripts/triage-report.ts [--hours 24]` prints the same log from a shell.

## Guard rails

- Only people this account sent a campaign DM to in the last
  `TRIAGE_ELIGIBLE_DAYS` (default 14) are eligible. Everyone else is not replied
  to, not notified about and not logged. One exception, and only with a script
  on file: someone who asks about the owner's paid service (see "The owner's
  paid service").
- Replies to Stories are left alone.
- Each message is claimed with a log row before anything is sent, so a repeated
  job can never send twice.
- After the owner replies to someone by hand, nothing is sent to that person for
  24 hours. A real question from them in that time is still flagged to the owner.
  The same holds for someone he paused from their notice, until he hands the
  conversation back (see "Pausing the automatic replies for one person").
- A reply is held to the way the owner says things (his rules, 12-01, after
  a follower told him the replies read like a mainland-Chinese shop's
  customer service): "好的", never "好的哦"; a space where a pause would be, not
  a "，"; and not a "～" or a "哦" on every reply. The guide tells the model so
  and his own sentences are written that way, but "not every reply" is
  counted across replies, which a model writing one reply cannot do. So the
  code counts (`inHisVoice` in `lib/triage/reply-text.ts`): of every
  `VOICE_CYCLE` (3) replies the account sends, the first may keep its "～",
  the second one "哦" or "喔", the third neither; "好的哦" and the commas go
  from all of them. Only decoration is taken: a "~" in a path or a command
  (`~/.claude`, `HEAD~1`) or next to a number ("3~5 天") is left alone, and so
  is everything in English. The log and the notice show what was sent. A
  draft is written the same way but keeps its "～" and "哦": he reads it first.
- The same fixed line is not sent to the same person twice within 24 hours, so
  "了解" → line → "好的" → line cannot loop. (The AI disclosure is the exception:
  it is given every time it is asked for.)
- One person gets at most `TRIAGE_DAILY_REPLY_CAP` (default 20; it was 6 until
  2026-12-29, which left people who were simply chatting without an answer)
  automatic replies per 24 hours. A real question that hits the cap goes to the
  owner; a courtesy that hits it is simply not sent.
- The model is shown the follow-up question the campaign asks ("does that make
  sense?"), so a one-word DM can be read as the answer to it.
- The request that sorts a message may answer from the page text, the owner's
  standing answers and the earlier turns, and may reason from them ("the page
  lists Mac commands, so a Mac works"). It may not recall: a price, plan,
  version, command or link that is not written in one of those is left to the
  request that answers what the page does not.
- No reply goes out by itself with a link the owner did not publish. A link or
  domain that is on neither the person's pages nor in the reply guide holds the
  reply: the owner gets it as a draft, with the link named, and decides. A
  plain file name (`npm.cmd`, `settings.json`) is not a link, so a
  troubleshooting reply can name one; a name whose ending is a top-level
  domain too (`install.sh`, `readme.md`) still counts as one. A tutorial
  page's own address is never handed out by a reply either: it is the
  campaign's to send (after its follow check, unless it was offered in the
  conversation and taken: then it is simply sent, his rule of 12-04).
- A screenshot is asked for only when the person says something went wrong,
  never in reply to a "can it / does it / how much" question.
- A link is re-sent once a day per person and campaign. To someone not yet
  talked with and never sent a link, only a confirmed follower gets it:
  nobody tapped "I'm following" there, so a follow status Instagram will not
  confirm gets the request to follow, not the link. Turns that only dealt
  with the link (a re-send, the Hong Kong question, a keyword) and
  pleasantries do not make someone "talked with", or a stranger could get
  past the follow check by asking twice. Both go
  out as plain text: Instagram on a computer does not show the button template
  a campaign's own messages use (Meta documents it as unavailable on the web),
  and "I cannot open it on my computer" is why many of these people write.
- A picture is fetched only from Instagram's own addresses, over HTTPS, up to
  7 MB and three per turn. Its address is kept in Redis for half an hour and
  never written to the database or the log; what is kept of a picture is the
  sentence the model writes about it.
- A failed send or model call is logged and never retried.

### How the owner's replies are told apart from the bot's

Instagram echoes every message the account sends, whoever typed it. The worker
marks a conversation as bot-active for three minutes each time it is about to
send; an echo inside that window is the bot's, any other echo is the owner's.
Handing a message to the owner sends nothing and so sets no mark, which is what
lets the owner's answer be recognised. The mark is written whether or not triage
is on, so there is no blind moment right after it is switched on.

## Setup

1. Deploy. The migration `add_dm_triage` adds three tables (`TriageSetting`,
   `TriageLog`, `TriagePage`) and changes no existing one.
2. Load the pages the model may answer from:
   `npx tsx scripts/triage-sync-pages.ts --pages <dir> --packs <dir> [--extra <dir>] --write`
   (run without `--write` first to preview). Re-run after adding or editing a page.
   A campaign is matched to its page by the link it sends, so every campaign
   needs a page with that exact link: `--packs` supplies links for the files in
   `--pages`, and `--extra` is a folder of pages saved straight from their
   published link, with a `urls.json` mapping file name to link.
3. Set these on the **worker** only — the web app needs none of them:
   - notices: `TRIAGE_TELEGRAM_BOT_TOKEN` and `TRIAGE_TELEGRAM_CHAT_ID`
   - answers and drafts: `ANTHROPIC_API_KEY` (Claude, through Anthropic's own
     SDK). `TRIAGE_CLAUDE_MODEL` picks the model and defaults to
     `claude-opus-5-5`; `claude-sonnet-5-5` and `claude-haiku-5-5` cost a half
     and a fortieth of it. Without an Anthropic key the worker uses Groq as
     before (`GROQ_API_KEY` and `TRIAGE_AI_MODEL`), so removing the key is all
     it takes to go back. The Settings page shows which one is answering.
   - optional: `TRIAGE_REPLY_DELAY_SECONDS` (default 5)
4. Switch the account to 試跑 on the Settings page and review before going further.

## Notices

Telegram, from a bot the owner creates:

1. In Telegram, message `@BotFather`, send `/newbot`, and keep the token it gives.
2. Open the new bot's chat and press **Start**.
3. Open `https://api.telegram.org/bot<token>/getUpdates` in a browser and read
   `chat.id` from the reply.
4. Put the token and the id in the worker's environment.

The first time the worker sees a token and chat id it sends one test message
("通知接好了") and the Settings page shows whether Telegram accepted it. A
rejected test is retried every ten minutes; a delivered one is never repeated.

One person is one message in the owner's chat. Everything they send within a
day is stacked into it, newest at the bottom, each line with its time, and the
message ends with one link to the sender's profile. No reasons, no extra text:

    IG 私訊需要你回：some_fan
    15:53「出現這個，裝不了」
    16:38「我好像裝完了」
    https://www.instagram.com/some_fan/

Most notices only tell. When the model answered, or a link was sent again, the
person's message is shown with what was said or done under it, the heading says
so, and the notice arrives without a sound:

    IG 私訊 AI 已處理：some_fan
    15:53「［圖片］」
    15:53 🖼 圖片內容：終端機顯示 claude is not recognized
    15:53 🤖 AI 已回「這是 Claude Code 還沒裝好哦，先照官方這頁裝起來～」
    https://www.instagram.com/some_fan/

Someone asking about the owner's paid service stands out from the people asking
about a tutorial (his wish, 12-20). Their notice opens with a red line, ends in
a tag that lists every such notice when tapped, and is pinned to the top of the
chat:

    🔴🔴🔴 客戶詢問：fan 🔴🔴🔴
    IG 私訊 AI 已處理
    15:53「有一對一的課程嗎」
    15:53 🤖 AI 已回「…」
    https://www.instagram.com/fan/
    #客戶

A person is marked when they are in a talk about the service (course.ts), or
when the reply writer says they are asking about it (`client`), and stays
marked for two weeks after they last asked (`CLIENT_SECONDS`). Their first
marked notice rings, whoever answered it. One person has one pin, always their
newest notice; the owner unpins what he is done with. A pin Telegram refuses
costs nothing but the pin.

The phone rings for what needs the owner (`IG 私訊需要你回`). A quiet notice
does not count as a ring, so the next message that needs him still rings.

Within half an hour of the last ring, a new line is added to the message that
is already there; Telegram does not ring for an edit. After that, the stacked
message is sent afresh and the old copy deleted, so the phone rings once and
the message is at the bottom of the chat again. Someone asking for the owner by
name always rings. Times are written on `TRIAGE_TIMEZONE` (default Asia/Taipei).

Instead of Telegram, `TRIAGE_NOTIFY_URL` (with optional `TRIAGE_NOTIFY_SECRET`,
sent as the `x-triage-secret` header) receives each notice as a JSON `POST` with
`text`, `senderId`, `senderName`, `messageText` and `reason`, at most once per
person every 30 minutes (a POST cannot be edited afterwards). Telegram wins when
both are set. A webhook has no buttons, so it gets no drafts.

## What the page does not answer

Until 2026-11-29 every message the page did not settle became a draft for the
owner to approve. He approved a quarter of them and the rest waited. His reason
for changing it: asked how something works, he asks the model too. So the model
now answers these itself, and he is told afterwards.

`lib/triage/reply.ts` is one request per such message. The model is given the
message, why the sorting step left it, the titles of the pages the person
holds and the start of the newest, the day's earlier turns, the question the
campaign asked, the list of tutorials the owner can send, any pictures, and the
reply guide. It decides one of three things:

| It says | What happens |
|---|---|
| the message is the owner's (`owner`) | nothing is sent; the owner is notified, with the draft the model wrote for him under the notice (see "Drafts and the buttons under a notice"). His list is in the guide (collaborations, prices, courses, whether Claude can be used in Hong Kong / Macau / mainland China), and the rules add: a favour asked of him, a thread he had in private, a complaint, an advertisement, anything it is not sure of. |
| the person cannot get or open their link (`resend`) | it never came: the campaign's link is sent again as plain text (straight away to someone already talked with, otherwise with the follow check). It will not open — the words say so, or the picture shows a page that will not open (`wontOpen`) — or they said they are in Hong Kong: see "A link that will not open". |
| a reply | it is sent, and the owner is told what was said |

What is checked before a reply is sent, whatever the model wrote:

- at most a few sentences (400 characters);
- a reply with a link the owner did not publish, one that hands out a tutorial
  page's own address, or one written in simplified characters is not sent: it
  is shown to the owner as a draft, with the reason (and the link, when a
  link is the reason);
- a tutorial is offered only when the reply really offers to send one and the
  model pointed at an entry of the list; the offer then stays open for twelve
  hours, and a "yes" (or "I followed", from someone asked to follow first)
  sends that tutorial;
- a reply that says a link is on its way ("我把連結傳給你") when nothing is going
  to send one is not sent either: it is shown to the owner as a draft. Words
  are all a reply is. The same sentence in a fixed line makes the owner's own
  sentence go out instead, and in an answer from the page sends the message on
  to this step;
- the day's cap on automatic replies applies; past it the owner is told.

### A yes, however it is said

Twice the bot asks something and waits for a yes or a no: "shall I send you
that tutorial?" and "are you in Hong Kong?". A list of the ways to say yes and
no settles the plain answers without a model (`answersYes`, `answersNo` in
`lib/triage/classify.ts`), including one given in several pieces: "好的。麻烦你了"
and a "谢谢你" sent right after it are two that say yes and one that says
thanks. That exact answer was not read as a yes on 2026-11-30: nothing was
sent, and the reply that went out instead said the link was coming.

No list holds every way of saying yes. What it does not settle, the model
reads (`lib/triage/answer.ts`): yes, no, or neither, and whether the message
says something else besides. It only reads. What a yes sets off was fixed when
the question was asked (the one tutorial that was offered, the one page the
person holds), so nothing in the message can make it send anything else. A
yes that comes with a question ("好，那些要收費嗎？") gets the tutorial, and the
owner is asked to look at the rest. A model that fails, or says neither,
leaves the question open and the message is handled like any other.

### A link that will not open

The pages are published on claude.ai, which does not open in Hong Kong or
Macau. Someone there who wrote "the link will not open" used to get the same
link again, as text. The owner's rules (11-30, 12-13, 12-15, and 12-18):

1. The link in question is the newest one sent to them in the chat: the
   newest campaign message that went to them (`priorLogs`), as long as it
   surely reached them. The bot does not guess from what they wrote which
   tutorial they mean.
2. "It will not open", however it is said, is caught before any model is
   asked (`saysLinkTrouble` in `lib/triage/region.ts`): 打不開, 開唔到, 入不到,
   看不到, 睇唔到, 無法使用 Claude, 地區不能用, 香港／澳門用不到 Claude,
   Unavailable, unsupported country, "it only opens Claude's site", any
   length. Words about something other than the link (an extension, a file, an
   install, payment, a VPN) do not count, and neither does a question whether
   Claude works in Hong Kong. A picture that shows a page that will not open
   is read by the reply writer (`wontOpen`), which is told which link was sent
   to them last (`describeLink`), and that saying Claude will not work where
   they are means the link will not open (his rule, 12-18).
3. The page has a Google Docs copy that has not gone to them: they are sent
   這是 Google 文件版 香港也打得開～ and its address at once, Hong Kong and
   Macau alike, with no question first and nothing left for the owner. The
   owner hears that it was sent.
4. The copy went already and they say it still will not open (not a
   question): they are told, once a day, to open it in Safari or Chrome or
   download it (`docs_tip`). After that: the owner is notified. A question
   asked after the copy went is answered like any other message.
5. A page with no copy yet: the link is sent again, as before; if they have
   said they are in Hong Kong or Macau, or the screen says the region is not
   supported, the owner is notified instead. Nobody is asked where they are
   any more (請問你人在香港嗎？ is no longer sent; an answer to it asked
   before 12-18 is still read).
6. It is no way around the follow check: the copy goes for a link that surely
   reached them (a `reveal:` row), or, for a link sent the moment they
   commented, to someone Instagram says follows or who was already talked
   with; anyone else gets the campaign's own message.

The bot cannot look into the owner's Google Drive. The addresses of the Docs
copies are filed in the page table, each as a row of its own under the page's
key with `::docs` behind it:

    npx tsx scripts/triage-sync-docs.ts --file <docs.json> [--write]

where the file maps a page key to the address of its copy. Only an address on
docs.google.com or drive.google.com is ever filed or sent. Each document has
to be shared as "anyone with the link can view". The file stays out of the
repository. Re-run it when a copy is made or replaced.

Whether Claude can be used in Hong Kong, Macau or mainland China is a
different question and stays the owner's; nobody is told how to get around a
region block.

It does not say it is an AI unless the person asks, and never denies it when
they do. A reply Instagram refuses to send is reported to the owner: nobody
approved it, so nobody else would know.

In 試跑 and 只開固定回覆 the request is not made, and the owner is notified as
before.

## The owner's paid service

Until 2026-12-07 a message about the owner's course or coaching was his alone.
His rule from that day: the system answers it, in his words and in his order
(`lib/triage/course.ts`).

| They | The reply | The talk is then at |
|---|---|---|
| ask about the service | thanks, what the service is, "what line of work are you in?" | `intro` |
| say their line of work | "then here is where it could help you": four points, numbered, and "shall we talk online?" | `invited` |
| say yes | the booking form's address, and "confirm the email you get" | `form` |
| say it is filled in | "see you then" | `done` |
| would rather not, at any step | one closing line | `done` |
| ask what it costs | no figure: "that depends on what you need, we will go over it on the call", and the invitation all the same | |
| ask whether it is online | "all online" | |
| ask anything else about it | no reply by itself: the owner gets the message, with a draft | |

The words are the owner's script. It is not in this repository, which is
public: it is filed as one row of the page table, under the key
`course::script`, from a JSON file kept beside the landing pages:

```
npx tsx scripts/triage-sync-course.ts --file triage-pages/course.json           # preview
npx tsx scripts/triage-sync-course.ts --file triage-pages/course.json --write   # save
npx tsx scripts/triage-sync-course.ts --remove --write                          # switch it off
```

**With no script on file the feature is off**, and every message is handled
exactly as before. The script is refused if a line is missing, if the form line
has no `{link}` for the address, if the address is not https, or if a reply it
makes could not fit in one Instagram message. The row is not a page: it has no
address and no keywords, nothing that looks for pages finds it, and the
Settings page does not count it.

A model does two things only (one request, `readCourseTurn`):

- it reads which step a message is. A message is shown to it when the person is
  in such a talk, or when the message names something of the service (課程, 陪跑,
  顧問, 報名, 企業, 導入, …). Everything else never reaches it;
- once a line of work is named, it writes the four points for it, from the list
  of what the service does that the script carries. Each point is checked
  before it is used: no address, no promised figure ("saves 10 hours"), no
  money, no simplified characters, no emoji, 8 to 90 characters. Four good
  points or none: with fewer, the message is the owner's.

It never writes a whole reply, never names a price, and never sends an
address: the one address is the script's own. A plain yes or no to the
invitation is settled by the same lists that settle every yes and no, with no
model asked. A step the model cannot read is never taken: in the middle of a
talk the owner is told, and before one the message is handled as it always was.

How it sounds (his rule): no "～", no "哦", no emoji but a check mark, and
numbered points. The script's lines go out exactly as he wrote them. Anything
else said to someone in such a talk, and any draft, is held to the same plain
voice (`plainVoice` in `lib/triage/reply-text.ts`).

Which step a talk is at is remembered per person for seven days from the last
step (`triage:course:` in Redis). Once it is `done`, the script says nothing
more to that person.

The owner is told of every step, with what was sent, and the phone rings for
the first one. "暫停 AI 回覆" under the notice takes the conversation from the
script, like any other. A line of the script is not counted against the day's
replies to a person; the script has its own limit (`COURSE_DAILY_REPLIES`, 8 a
day), and past it the owner takes over.

### Someone who was never sent a campaign

They are answered too (his rule), and this is the one case in which triage
touches a person no campaign wrote to:

- their message is taken only if it names something of the service (for them a
  bare "what do you charge?" counts as well), if they are already in such a
  talk, or if a message of theirs that was taken is still waiting its turn. A
  picture opens nothing, and nothing is opened with someone the owner is
  already answering by hand;
- if the model then says the message is about something else, or cannot say,
  the message is **forgotten**: its log row is deleted, nobody is told, nothing
  is sent. A private conversation still leaves nothing in this app's tables;
- once they are in a talk, whatever else they write is never answered by
  itself. A thank-you gets the usual line; anything more goes to the owner as a
  draft. No link is ever re-sent to them: no campaign sent them one;
- the notice names them by the username Instagram gives for them
  (`getUserName`), since no campaign has it on file.

Only in 全開, and only with a model set up: in 試跑 and 只開固定回覆 the script
is not used at all.

## Drafts and the buttons under a notice

A draft is what the owner gets with a message that is his to answer (his
rule, 12-02): the model does not reply, but it writes what he would most
likely say, and the notice carries it. A reply the model wrote that may not go
out by itself (see above) arrives the same way. The reason is not written into
the notice; he asked for it short. Under the draft are two buttons, and under
those the pause button:

    IG 私訊需要你回：some_fan
    15:53「可以再給我一次連結嗎」
    草稿：連結在這裡哦～ https://claude.ai/artifact/…
    https://www.instagram.com/some_fan/
    [ 送出 ]  [ 修改 ]
    [ 暫停 AI 回覆 ]

No draft comes with what the model was never asked about: a video or a file,
someone the owner is answering by hand or has paused, a request for him in
person, a message handed over by a rule rather than by the model.

| Button | What it does |
|---|---|
| 送出 | asks once more (確定送出 / 取消). The second tap sends the draft from the owner's Instagram account. |
| 修改 | the bot asks for the owner's own wording, with the draft shown ready to copy. What the owner replies to that message is sent in place of the draft. |
| 不用回 | drops the draft. Nothing is sent. Only on notices sent before 12-02: the owner asked for the other two alone, and a draft he does not want is simply left. |

### Pausing the automatic replies for one person

Every notice has one more button, under the draft's when there is a draft. It
is about the person, not about a message (the owner's wish, 12-01):

| Button | What it does |
|---|---|
| 暫停 AI 回覆 | nothing automatic is sent to this person any more, for thirty days or until the other button is pressed. A real question from them still arrives as a notice. Shown while the automatic replies look after the person. |
| 繼續 AI 回覆 | the conversation is handed back: the pause, the 24 hours after a hand-typed reply and the 24 hours after "I want the owner" are all lifted. What the person wrote meanwhile and nobody has answered is answered now, as one turn. Shown while the automatic replies are quiet for the person, whatever the reason. |

A tap is written into the notice (`⏸ 你按了暫停…`, `▶️ 你按了繼續…`) and the button
turns over. One tap is enough for either.

"Nobody has answered" is read off what is known (`lib/triage/held-back.ts`):
messages logged as skipped since the owner's last hand-typed reply to that
person, since the last reply sent from here, and inside Instagram's 24 hours.
A message the model already looked at and left to the owner is not looked at
again. The turn that answers them is an ordinary one, with every check a turn
makes (the mode, the day's limit, whose the message is); it runs as a job on
the worker, so a tap never waits for the model. A picture whose address has
aged out (half an hour) cannot be looked at any more, and the owner is told
so. A tap on 繼續 that arrives late, because the worker was restarting, is not
acted on: the owner is asked to tap again.

A notice that Telegram will not take with its buttons is sent without them.

Afterwards the notice shows what went out and the draft's buttons are gone:

    IG 私訊已回：some_fan
    15:53「可以再給我一次連結嗎」
    15:55 ✅ 已回「連結在這裡哦～ https://claude.ai/artifact/…」
    https://www.instagram.com/some_fan/

**A draft is never sent by itself.** The only code that turns one into a
message is `lib/triage/owner-actions.ts`, and it acts on one thing only: a tap
or a reply from the chat the notices go to. Sending a draft counts as the
owner having answered in person, so "do you want the owner?" is no longer the
open question for that conversation.

Guard rails:

- Only the chat named by `TRIAGE_TELEGRAM_CHAT_ID` can act. A tap or message
  from anywhere else is ignored without a reply.
- A draft is stored on the log row of the message it answers (`TriageLog`:
  action `ESCALATED` with a `replyText`). Sending claims that row first
  (`ESCALATED` → `SENT_BY_OWNER`), so a double tap, a redelivered update or a
  second worker cannot send it twice.
- One draft per person: a newer message's draft replaces the older one, and
  the notice always shows the one for the latest message.
- When the owner answers that person by hand in Instagram, the waiting draft
  is dropped and can no longer be sent.
- A draft older than 24 hours is not sent (Instagram would refuse it anyway).
- A failed send is not retried — Instagram sometimes reports an error after
  delivering. The notice says `⚠️ 沒送出去` and the owner replies in Instagram.
- A tap on 確定送出 that was waiting while the worker restarted does not send;
  the owner is asked to tap again. A typed reply more than five minutes old is
  not sent either.
- What is sent this way does not count toward the daily cap, and it counts as
  the bot's sending rather than as the owner typing in Instagram: triage keeps
  looking after that conversation, so the person's next message gets its fixed
  reply or a new draft as usual.

How a tap reaches the worker (`lib/triage/telegram-updates.ts`): the worker
long-polls Telegram's `getUpdates` with the bot token it already has. There is
no public address to protect and nothing new to configure. Two things follow:

- Only one process may read a bot's updates, so the right to read is a 90-second
  lease in Redis (`triage:tg:poller`), renewed while the worker runs and given
  back when it stops.
- A bot that has a webhook set cannot be read this way (Telegram answers 409).
  The Settings page then shows the buttons as not connected; use a bot that is
  not shared with another program.

## Meta's rules this stays inside

Replies go only to people who messaged first, within 24 hours of their last
message, through the official Instagram messaging API. A human is always
reachable, and replies the model sends by itself are labelled as automated. A
draft the owner read and chose to send is the owner's own message and carries
no label.
