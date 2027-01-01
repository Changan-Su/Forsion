# Forsion changelog

## Unreleased

- **New whiteboard / notebook** — Whiteboards and notebooks now share one entry. Click "New whiteboard / notebook", then pick "Infinite canvas" or "Notebook" by its picture. For a notebook, choose the paper, size and orientation; B4 is new. The dialog opens on the kind you last created. An infinite canvas no longer asks for a paper size when you create it; you can still set one from the board's menu. In the `/` menu inside a note, "Drawing" is now called "Whiteboard", and searching for "drawing" still finds it.

## 2.15.19 (2026-12-30)

- **Media is built into the desktop app** — Start a chat, choose Media from the mode menu below the message box and describe the picture or video you want. Choose the model, aspect ratio, duration and image count above the box. Pictures and storyboards appear on the right. Videos play in the chat. You can turn off Media in Settings → Plugins.
- **Review a video request before filming** — Add a video provider and enter your API key in Settings → Models → Models & services. If you have no video model, the message box lets you know. You can still draw with an image model. Edit the description and settings on the confirmation card, then press Film to start. Fixed a bug that sometimes hid the card when a reply ended.
- **Ask an agent to create a table and form** — Try “Make an event signup form with a name and a choice of sessions.” The agent sets up the columns, views and form, then shows the table in the chat. You can undo this. If you’ve edited the table since, Forsion keeps it and explains why.
- **Edit tables in chat** — Ask an agent to add columns, edit options or change views and form questions. The card lists the changes and lets you undo them. The agent asks before deleting a column with data or affecting a published view. You’ll also get a prompt if undoing a change to the table’s settings could reveal hidden content or questions to visitors again.
- **Customize the desktop app with Tangu** — Try “Add a reminder below the chat box to check attachments before sending.” Tangu can make a local add-on. In Settings → Plugins → Installed plugins, if Plugin add-ons is off, turn it on and restart. Review and load the add-on. Open Forsion UI add-ons, enable only add-ons you trust, then turn off Original only. This switch is on by default. Turn it back on to restore the interface without losing individual add-on settings.
- **Edit text directly in Better Slides** — Open a presentation from your library on desktop, choose Edit and double-click a text box to edit multiple paragraphs or mixed formatting. You can also edit some placeholders positioned by the slide layout. If the file changes elsewhere, your drafts stay in place. You can save unfinished edits as a draft before loading the new version.
- **Computer Use on Mac** — Fixed the alignment of the blue window outline and clicks. After a screenshot, Computer Use cancels a background click if the target window moves or resizes, or if a pop-up from the same app appears, disappears, moves or resizes at the click point. If a window on the same level covers the target, the click may still reach the original window. Experimental Live control is off by default. Turn it on to control apps by voice during a call. After a brief rate limit, it waits before checking the window again. It checks the recipient and protects existing drafts. If you change your request and it’s unclear whether a message went out, Computer Use must enter different text and check the recipient again before sending. If you revise a message, it blocks a predicted action that would press Return too early or type the wrong text.
- **Cloud sync** — On Windows, Extend can distinguish adjacent file IDs even when the numbers are very large. When you reconnect or a deletion is retried, Extend checks both sides again to avoid deleting a new note with the same name. If the cloud reports that a folder isn’t empty, cleanup skips it and continues with the others.
- **Switch membership plans** — After turning off auto-renewal in Alipay, you can switch plans once the store confirms you’re eligible. Your first payment converts the remaining value of the old plan into extra days on the new one.
- **Year in review** — Once the event opens, you can share your tree and claim a Super Reset Card and a Plus trial card under Yearly gift. Activate each card separately from your backpack.
- **Switch between personal and organization windows** — If opening a window takes time, Forsion shows which one you’re switching to. Restarting from an organization brings you back to its window. If Forsion Business is enabled, it opens by default for the organization unless you’ve chosen another startup location.
- **Open and switch chats** — Chats open faster the first time when you have many on this computer. Buttons also respond faster on desktop. Forsion does less layout work and redrawing when you switch long chats or workspaces, scroll the outline, toggle sidebars, resize the message box or switch menus.
- **Chat side panel** — On desktop, the right panel in Tangu chats now shows only Summary by default. To see details, project files or the outline, open a new tab and choose the view under Tangu side panels.
- **Calendar and workspaces** — The calendar opens before loading events in and around the visible dates. Reopening a workspace takes fewer layout updates.
- **Find commands in notes** — Type `/` to see all available commands. Type `/ex` to select Drawing or `/excel` for Better Sheets if it’s enabled. In the Chinese interface, you can also search by pinyin or initials. Try `/bb` for Drawing.
- **Preview and edit notes** — Selected text is highlighted in note previews in the main window. When another app edits other cells or adds or removes rows or columns, Forsion tries to keep the cursor in the cell you were editing.
- **Work across windows** — Pinning toolbar buttons in two windows at once keeps both choices. Fixed a bug that could mix up the contents of simultaneous pastes in Mini and the main window.
- **Window positions and shortcuts** — On Windows, disconnecting a display while resizing Mini no longer leaves the window out of place. Protected shortcut icons are preserved. On Linux with X11, switching Units repeatedly no longer shifts the window.
- **Save checks before automatic updates on Windows** — Before installing an update while you’re away, Forsion asks windows with pending changes to save notes, whiteboards, tables and workspace Markdown files. If a window reports a failure or doesn’t respond in time, Forsion postpones the update and tries again later.
- **Drag files to other apps** — On Windows and Linux, hold Ctrl while dragging files from the files panel to another app. Fixed a bug that could overwrite files with matching names when dragging several files out of a plugin.
- **Forms in chat** — Even on long forms, all confirmed answers go through together without an extra message.
- **Resume on your phone** — If your phone reconnects during a task, your follow-up messages and team replies return to their place in the chat. They no longer move back to the message box or appear as stopped.
- **Switch cloud notes on the web** — You’ll see download progress when opening another note instead of the previous note’s contents. A note you just edited reopens after it finishes saving.
- **Subscribe to plugin add-ons** — If you need the original plugin first, you can confirm installation in the subscription window. Cancel installation and you won’t be subscribed.
- **Send images to a model** — The Windows, macOS and Linux apps now use a built-in Rust tool to resize and compress supported images by default. If the tool is unavailable or can’t handle an image, Forsion automatically uses the previous method.
- **Kimi K3.2 Flash** — Choose from five levels of thinking when using a TokenPlus API key.
- **Develop plugins** — Plugins can use Forsion’s profile cards and message lists. On desktop and Android, the local Tangu engine in single-account mode looks for matching developer guides when it recognizes your app version. Once downloaded, the guides are available offline.
- **Other fixes** — Skipping the welcome tour keeps it from covering the home page later. Long plugin names no longer push switches out of narrow windows. Keyboard focus is easier to see on cards, tables and video controls.

## 2.15.18 (2026-12-28)

- **Codex sign-in on Mac** — Forsion can now receive the OpenAI callback over both IPv4 and IPv6. The browser confirms sign-in only after your credentials are saved on this computer. If the sign-in port is busy, Forsion lets you know before opening the browser.
- **Choose a model for subagents** — Set a default model for subagents in Settings and see which model each subagent is using in the conversation.
- **Keep note drafts when quitting** — If you edit notes in several windows, Forsion can restore drafts from each window when you reopen the app.
- **Easier controls in small windows** — Collection actions stay visible in narrow plugin store windows. On Windows with one display, scaling up to 100%, and a work area of up to 2,097,152 pixels, resizing a Mini window now keeps cards aligned with their click targets.

- **See and fill in forms right in the chat** — After an Agent makes or changes a form, the table card opens on it and shows the first questions. "Show all" unfolds it in place, and submitting adds a row to the table. To edit the questions or see results, use "Open form". Ask who answered, and the card shows the table instead.
- **See what the agent is doing** — While the agent works, the live line no longer jumps back to “Edited N files · Ran N commands” after every step. What the current step is for stays up longer, and quick reads and writes no longer push it off. The totals are back once it finishes, and you can open the line to see every step.
- **See how long a video has been filming** — After you press Film, a ring turns in the middle of the card, with the time so far inside it. The first frame fills the background, or two soft lights when there is none. When the video is ready, the picture comes into focus. While it waits in line the ring is empty. With reduced motion on, the ring stands still and the time keeps counting.
- **A database file that can’t be read is no longer overwritten** — If the file can’t be read for a moment just before saving, Forsion no longer writes over it. Your edits are kept and retried, then saved together with changes made elsewhere once the file can be read. If they still aren’t saved after 3 seconds, a notice above the table says so, with a Retry button.
- **Database edits in an online vault survive an expired sign-in** — Edits that were not saved stay on this device, and Forsion tells you how many databases are waiting. Sign in again and reopen the same online vault to finish saving, even after you quit Forsion. If the same cell was also changed elsewhere, or the original database is gone, your whole version is saved as a copy. Signing in with another account never touches your vault or theirs.
- **Editing a database on your phone no longer overwrites other changes** — Before saving a database in a vault on your phone, Forsion checks whether a plugin or another window has changed the file. If it has, both sets of changes are kept instead of one replacing the other. Plugins can now edit databases in phone vaults too.

## 2.15.17 (2026-12-27)

- **Stop really stops** — When a tool ignores Stop, the turn still ends within a few seconds, and commands moved to the background stop with it. If a stop is not confirmed, the chat no longer stays on “running” and you can press Stop again. Messages still waiting in line stay where they are, marked “Queue paused”, until you send another message.
- **Notebooks can scroll up and down** — In the title row of the Pages overview, or in the whiteboard’s ⋯ menu, switch a notebook to vertical scrolling to see all its pages in one strip. To do this for every notebook on this device, choose “Always scroll vertically” in Settings → Notes → Notebook scrolling. Notebooks you have not changed still turn sideways.
- **A reminder when you are away** — When a task on your computer is waiting for your approval or answer and you have left, Forsion sends one line to a chat channel you have connected. It says which computer and how many items are waiting, never what they are. Turn it off in Settings → Channels.
- **Handle computer tasks from a chat on your phone** — Reply “show” to that reminder to see the full request, then reply “approve” or “reject”. You can answer questions there too. Only you, from the paired chat, can do this. After 10 minutes you need to view the request again.
- **Agents can message you first** — Turn on “Let agents message you on their own” in Settings → Channels and choose which channels they may use. An agent can then send a message from your inbox to your phone as well. Off by default, with at most 3 messages an hour for all agents together.
- **Chat channels now need pairing** — When you connect a channel such as Telegram or QQ, your computer shows a 6-digit code. Send it to the bot in a direct message to finish connecting. Before, the channel went to whoever wrote first. Direct chats you have already connected keep working.
- **Channels accept direct messages only** — Messages in a group can no longer give an agent work or approve anything. If a channel was linked to a group, it is disconnected after this update and a message in your inbox tells you which one. Connect again in Settings → Channels, then message the bot directly. Your chat history stays.
- **Reminders when a task needs you** — When a task on this computer stops for your approval or answer and you are not looking at that chat, a card appears. If Forsion is not in front, you also get a system notification that opens the chat. You can turn this off in the notification settings.
- **Vault trash empties itself** — Notes and files deleted from a local vault are permanently removed after 30 days. In the trash you can change this to 7 days, 90 days or Never, and each item shows the days left. For items already in the trash, the count starts from the first cleanup after this update. Online vaults are not cleaned automatically.
- **When background quota runs out** — Forsion no longer mentions it at the end of unrelated chats. Activity shows one message with what has stopped and when it resumes. Memory carries on with the model of the current chat and uses that model’s quota. To prevent this, turn off “Use the conversation’s model when quota runs out” in the memory settings.
- **Sign in without leaving Forsion** — Signing in now opens a dialog inside Forsion, where you can use a code or a password, sign up, or reset your password. On phones it slides up from the bottom. WeChat sign-in still uses the browser.
- **Your year in Forsion** — The days you used Forsion this year grow into a tree, one leaf a day, and you can save it as a picture. Open it from the event centre, on a computer only. The numbers are worked out on this computer and never uploaded.
- **Windows paths in chat** — Click a file or folder path from this computer in a chat to open it: folders open in File Explorer, files open as a preview in Forsion. Put paths that contain spaces in quotation marks or code formatting.
- **Faster start and send** — You can type in the message box while the engine is still starting and send once it is ready. A slow MCP server no longer holds up the start. In long chats, your next message no longer waits for the last summary. Model providers work as soon as you save them, without restarting the engine.
- **Smoother large vaults and canvases** — Renaming, moving and reindexing are faster in vaults with many notes, dragging and zooming a canvas is smoother, and sorting a database by a relation column no longer freezes it.
- **Computer use** — The bundled plugin is now 0.7.14. In Mac windows that can only be read from screenshots, two more cases that could send an old message again are closed, and pressing Return after opening a contact from search is no longer blocked by mistake.
- **When a settings or layout file is damaged** — If the file with your automation rules or Space layouts cannot be read, Forsion keeps it and no longer overwrites it with empty content.
- **Other fixes** — Chats opened in a new window show their history. `/historian` and `/muse` open their pages again. ⌘← or Home after a wikilink goes to the start of that line. You are told when an external calendar could not be saved. Opening a deleted note on a phone no longer creates a blank one. On the web, your default model is kept after a refresh.
- **Form results** — Form views have a new Results tab. It shows how many responses came in and when the latest arrived. Single-select, multi-select and checkbox questions show a count and percentage for each choice, number and date questions show a distribution, and text and link questions list what each response says. Questions you can only fill in inside the app, such as relations and people, show just a count. Only responses submitted through the public form are counted by default; you can switch to all rows. Click a bar to list exactly the responses it counts. Editing cells or deleting rows there changes the original table.
- **Edit a form question in place** — Select a question to change its type, required setting, description, options layout and default value right there. Click an option to rename it, and answers you already have follow. Drag options to reorder them, or paste several lines to add several options. You can switch the question type directly, and you are told first if existing answers are affected. Editing a question no longer renames its column. Changing a type, removing a question and removing an option can be undone. When you fill in a form yourself, choice questions only accept existing options.
- **Forms: “Other, please specify” and follow-up questions** — Add an “Other” option to a single- or multi-select question. When someone picks it, a box appears for the details, and what they write goes into its own column. Any option can have one: open More next to the option and choose “Ask for details”. You can also show a question only after certain answers to an earlier one, with “Condition” under the question or “Add a follow-up question” in the option’s More menu. Questions that stay hidden never block submitting. In tables whose rows come from notes, you can set conditions but not add details boxes or follow-up questions.
- **Forms: people can view and edit their own response** — For forms that require sign-in only. In the Share / Publish card, turn on “Require sign-in”, then “People can view their response”. For 30 days after submitting, anyone who opens the link again with the same account sees what they sent. Turn on “People can edit their response” as well, and their changes go to the same row. Cells you changed yourself are kept, and rows you deleted do not come back. After the form stops accepting responses, people can still view theirs but not edit it. Both settings are off by default, and appear only when the server supports them.
- **Agents remember the posts they did not publish** — In a private chat on your computer, ask a Super Agent about posts it wrote in the background but did not publish. It can tell you what the latest three say and where to read and publish them: its profile, then Super Agent, then Records.
- **Home** — The classic home, the page with the large clock, wallpaper and chat box, has been removed. Home now opens Daily planner on computers, on the web and on phones. If you had picked the classic home you are moved over automatically; any other home you picked stays. To change the cards, choose Edit layout at the top right. ⇧⌘O (Ctrl+Shift+O on Windows) still opens the Space organizer.
- **Switching Spaces no longer keeps using more memory** — The pages you switch away from are now released. Before, memory use kept growing the more you switched back and forth.
- **Web pages in Luoshu show right away** — HTML in a post no longer needs a click, and the feed shows a preview too (posts with a cover photo keep the photo). The preview is as tall as its content, so a short page no longer pushes the comments away. Long pages scroll inside the preview, and pages over 512 KB still need a click. Scripts and external resources stay disabled.
- **Phone screen control permission** — Each permission now covers the current conversation only and ends after ten minutes. Allow it again to continue. Screen content is no longer stored as is in the conversation. Install Forsion and Forsion Hands from the same release to keep using screen control.
- **Failed tasks and questions now show in Activity** — When a task has failed and you have not looked at it yet, or ends by asking you something, it gets a row under All and Unread in Activity. A failed task says why, for example out of quota or a network error, and a question shows the question itself. These only light a small dot on the bell; the number still counts just the approvals and question cards waiting for you. Expand Activity and click a row to read and reply on the right while the list stays put. Rows you have read fade in place, and are cleared when you change the filter or leave Activity. Chats and letters no longer drop down the list the moment you read them either. On your phone, Quick access → Activity shows a Tasks section when there are any; tap a row to open that conversation. Questions from tasks on your connected computers are listed there too.
- **Conversations run by Claude Code, Codex and other engines** — When a reply to something you sent ends with a question, the conversation is now marked as waiting for you too.
- **Database columns whose type you changed** — Opening a cell and leaving without changing anything no longer loses what was in it. Before, if you turned a text column into a number column, clicking “abc” and then clicking elsewhere erased it. A checkbox turned into text, or text turned into a date, was erased the same way, and multi-select turned into text was merged into one string that could not be split back into its options. Now the original content is still there when you switch the type back. A web address without `https://` is also left as it is when you only open the cell.
- **Folders on Windows** — While Forsion is open, a folder in your vault that has subfolders can now be renamed and moved in File Explorer; before, Windows said it was in use. In a vault on an exFAT drive, a deleted folder no longer leaves behind an empty folder that cannot be opened.
- **Reminders on Windows** — Sometimes no system notification appeared for things like “waiting for your approval” while Forsion was open and you were using another app. It now appears.
- **Share a database from inside a note** — Databases embedded in a note now have "Share or publish this database" in their toolbar, so you no longer open them on their own page first. An embedded form can be published from its Edit page too. Only the database is shared, not the note around it.
- **Change a table view's layout** — You can switch an existing view to another layout instead of adding a new one. Click the current view's tab and pick a tile at the top of the menu: table, list, board, calendar, gallery, chart or Gantt. Forms are not included. Filters, sorting and hidden columns stay as they were.
- **Quit right after writing** — Write on a whiteboard or in a notebook, or change a database cell, then quit Forsion right away: the last change is now saved. Before, it was lost if you quit within about a second. The same goes for closing a whiteboard that is open in its own window.
- **Undo in databases** — Press ⌘Z (Ctrl+Z on Windows) in a table to take back cell edits, deleted rows and columns, type changes and option changes; ⇧⌘Z (Ctrl+Y on Windows) redoes it. Deleting a row or column no longer asks first: a notice with an Undo button appears instead. Undo only takes back your own changes, never form answers or edits from another device. Renaming a note property and changing the table’s source cannot be undone.
- **See the result before changing a column's type** — When some cells cannot be converted, you first see how many and a few examples, and nothing changes until you confirm. Those cells keep their text in gray, in exports too, and it is still there if you change back. When you turn text into multi-select, you can split it at commas. Typing letters in a number cell now tells you it only takes numbers.
- **Database options** — Open an option cell and use More next to an option to rename it, change its color, merge it into another option or delete it. Drag the handle on the left to reorder. Renaming and merging update every cell that uses the option (not available for tables whose rows come from notes), and sorting by the column follows the order of its options.
- **Database columns** — Click a column name to insert a column on either side, copy the column, or freeze up to it so it stays on the left while you scroll sideways (not in very narrow windows). Name a new column by typing right away. On a record page, click a property name to open the same menu.
- **Longer text in databases** — Open a text cell to see all of its text; it grows as you type. On a record page, press ⇧Return for a new line.
- **Select cells in databases** — Click a cell to select it; click again, press Return or just start typing to edit it. Drag, ⇧-click or press ⇧ with an arrow key to select a block, press ⌘A for the whole table, or click a column name for the whole column. Copy and paste to and from Excel and tables on web pages: rows are added when there are not enough, and cells that cannot take a number or date stay as they were, with a notice of how many. Press Delete to clear, drag the small square at the corner or press ⌘D to fill down; each of these is one step to undo. Tick rows at the left edge, then use the bar below the table to edit a property, copy or delete them together; the Delete key deletes them too. When rows come from notes, deleting a row also deletes the note file and its subpages: you are asked first, and ⌘Z cannot bring them back. Read-only tables let you select and copy, not edit. On Windows, use Ctrl instead of ⌘. On touch screens, one tap still opens a cell for editing.

## 2.15.16 (2026-12-26)

- **A workspace for organization agents (Mac)** — Give an organization agent on your computer a folder, and choose who can hand it work. A teammate describes a job in the organization chat; the agent answers right away, does the work on your computer and posts the result. A git folder is worked on in a separate copy, so files you are editing stay as they are. Pushing, deleting and going online ask you first. Needs the Business plugin 0.5.6.
- **After leaving an organization** — When your account is removed from an organization, its space on this computer locks and can no longer be opened. No files are deleted, and it works again once you rejoin. It also locks after 14 days without a successful check with the cloud, and opens again when a check succeeds.
- **Table forms** — The form view is now a one-page questionnaire. Edit the title, questions, options and order in place. Publish it and share the link; people answer without signing in and their answers go into the table. You can set a closing time or stop collecting whenever you like.
- **Publish a table by view** — A table opened on its own can be shared and published, with one link per view. Visitors see only what is in that view.
- **Let Tangu edit tables** — Tangu can query, summarize, add, edit and delete rows directly, and its changes can be undone. It asks first before deleting rows or changing many at once.
- **Table calculations** — Pick your own option colors. Rollups gain median, unique count, percentages and more, and formulas gain date functions. Page links in a record's text complete as you type and open on click.
- **Plugin suggestions** — While Tangu works on something, it may offer a store plugin made for that job, each one only once, with a Not interested button. The store's front page has a new “For you” group, where suggestions can also be switched off altogether.
- **Says the plan first** — For work that takes several steps, Tangu now says in a sentence or two what it is about to do before it starts.
- **Long conversations** — After a conversation is compacted, Tangu can still look up the original messages instead of relying on the summary alone. If a summary cannot be made, the original content is not replaced.
- **Long-running commands** — A command that reaches its time limit moves to the background and keeps running instead of being stopped.
- **Muse and quotas** — When the model Muse uses in the background runs out of quota, Muse pauses and tells you, then carries on by itself once the quota is back and catches up on what it can.
- **Startup** — The built-in engine starts faster. Until it is ready, the message box says Tangu is starting instead of asking you to connect a backend. A busy computer no longer makes the engine restart over and over.
- **Computer use** — If you touch a window after Tangu looked at it, Tangu looks again before acting. The same message is less likely to be sent twice, and a locked screen is reported right away. The bundled plugin is now 0.7.13.
- **Import from other AI apps** — Importing MCP servers no longer clears the ones you already have. If the existing settings cannot be read, it names the file and changes nothing.
- **Editing code files** — Files with Windows line endings are no longer edited on the wrong line or left with mixed line endings and indentation.
- **WeChat, QQ and Telegram** — If the engine restarts partway through, the result of a task still goes back to the contact who asked.
- **Dragging files out (Mac)** — Letting go too early while dragging a file into another app no longer freezes Forsion.
- **Windows** — New documents can be created in a vault on an exFAT drive, and pasting into the previous app works after the first time too.
- **Phones** — The first message of a new chat stays on screen while it sends, large files opened from the cloud show download progress, and dialogs and menus stay on screen on Android phones with an older system WebView.
- **Tables** — Fixed rows you had just added sometimes appearing twice when the file changed elsewhere before the save was confirmed.
- **Picture search** — Tangu can find existing pictures on the web and show them right in the conversation, each with its source page one click away. It needs DeepSeek Search turned on in Settings → Models → Web search, or picture search enabled on the cloud your account uses.
- **Update source** — “Download from” in Settings → About is now “Update source”. The side you pick is where Forsion looks for new versions and downloads them first. Auto, the default, checks both the website and GitHub and tells you as soon as either has a new version. The current version on each side is shown below. If you had already picked GitHub, you are now told as soon as GitHub has a new version. The Android app has the same setting on its About page.
- **See what is happening right now** — The line for the current step in a chat says more. A file being written shows its name right away, a running command shows one sentence about what it does (open the line to see the command itself), and with GPT models the thinking line shows the current heading.
- **Genesis 1.0 theme** — The old Genesis theme has been removed. Anyone still on it, phones included, moves to Genesis 2.0 automatically. The Classic palette changes to the Genesis 2.0 palette; colors you picked yourself stay. To get the old colors back, choose Classic under Settings → Appearance.
- **Notebooks** — A new kind of file for handwriting page by page. Choose New notebook from the New menu in the note list, pick lined, grid, dotted, Cornell or blank paper, and start writing. Swipe sideways to turn pages; keep swiping on the last page and let go to add one. On a computer, scroll past the edge of the page or use the arrow keys. Tap the page number to open Pages, where you can drag to reorder, insert, duplicate, change paper and delete. To write a small part of the page enlarged, choose Zoom writing: a large pad opens at the bottom and moves on as you reach the right.
- **Export a notebook as PDF** — Choose export in Pages to save one PDF. Ink and paper lines stay sharp at any zoom. You can export only the pages you selected, or leave the paper lines out.
- **Turn a whiteboard into a notebook** — On a whiteboard with paper, choose Turn into a notebook from the ⋯ menu. It is cut page by page into a new notebook of the same name beside it. The whiteboard stays as it is.
- **Paper on whiteboards** — On phones a paper board opens at page width with the top of the page below the toolbar. New page adds one page per tap and moves you to it. Changing the paper size or orientation keeps everything on its own page, and undo brings back both the paper and the content.
- **Whiteboard gestures** — In pen mode, two fingers can now zoom the board as well as move it, and the board stays under your fingers. Ink lands where you touch on a board that slid into place.
- **Android page transition** — Moving between the session list and a chat is now animated by Android itself, so it stays smoother while the page is busy, and swiping back from the screen edge follows your finger (Android 14 and later). Swiping back from the middle of the page works as before. Needs the new Android package.
- **Table line charts** — Dates on the axis are written like 12/24 instead of being cut to “2026…”. A chart by day draws every day and no longer folds more than twelve days into Other.
- **Table cards in chat** — Ask Tangu about a table and that table appears next to the answer, showing its current data. Switch between the conditions of this question and the views the table already has. For a chart, a calendar or a board, just say so, for example “chart what I spent each day”. Open table opens what the card is showing. On a computer, Save to dashboard, Add to cards and Put on Home keep it around.
- **Widgets that record into a table** — When Tangu makes a ledger or tracker widget, it can record straight into one of your tables, for example “make a spending card that records into Bills”. Say “lunch 38” and the table gets a row, with the card and your dashboards following. Add a record at the bottom of the card opens a new row of that table. Click Linked to… to open the table, use another view, choose another table or disconnect. If the card already has records, it asks whether to move them; you can undo that, and the originals are kept. Renaming or moving the table changes nothing. If a column or the table is deleted, or cannot be read right now, the card says so.
- **Colors from content use less power** — The shell no longer samples colors every second while the page is unchanged or the window is in the background, so an idle computer does less work. While a video plays, the shell updates its colors at most about every 5 seconds.
- **Xyra and her snowman** — Xyra stops building the snowman in a new chat when you switch to another window or leave the keyboard and mouse alone for a minute, so an idle computer does less work. Come back and move the mouse, and she carries on from where she stopped.
- **Share and publish on desktop** — Notes and databases can now be shared, published and unpublished on your computer, both in cloud vaults opened online and in local vaults with full sync. For a fully synced vault, Forsion syncs first and creates the link only when the cloud copy is the one you are looking at. If you cannot share yet, it says why and what to do next.
- **Clipboard plugins (Windows)** — Files a clipboard plugin puts back on the clipboard now paste in File Explorer; often nothing was pasted before. Content marked as not to be recorded, such as from password managers, stays out even while another program has the clipboard open. The list of apps to leave out now works for apps from the Microsoft Store.

## 2.15.15 (2026-12-25)

- **First install** — The built-in engine now also starts for people who skip the first-run guide. Until now, anyone who skipped it and signed in later from the bottom left kept seeing “Connect a backend in settings first” and stayed on the classic home; opening the app after updating fixes this. If you saved an external connection under Settings → General → Connection, it stays external. To use the built-in engine instead, click Change there, pick Managed (built-in), then Switch to managed and start.

## 2.15.14 (2026-12-24)

- **Unread in organizations** — When an organization has messages you have not read, a red dot appears on your avatar at the bottom left in Personal, and that organization's row in the account panel shows how many. Both clear once you read them in the organization. The count needs version 0.5.5 of the Business plugin; earlier versions show only the dot.
- **Media player** — Run “Open media player” from the command palette to play a local audio or video file, or paste a public HTTPS video URL (m3u8, mp4 or webm). You can choose the quality, audio track and subtitles, and use picture in picture. Online videos play only if the website allows it.
- **External calendars** — With the calendar open in two windows, an .ics subscription added in one is no longer overwritten by the other.
- **Error box on Mac** — A suddenly dropped network connection no longer opens “A JavaScript error occurred in the main process” (setTypeOfService EINVAL).

## 2.15.13 (2026-12-24)

- **Organizations** — When you join an organization, Forsion sets up a separate space for it on this computer, already signed in and stored apart from your personal one. Switch between Personal and the organization from the account panel, or open it in its own window. It runs in the background while Forsion is open, so you still get its messages, and quits when Forsion quits. The account panel also adds “Join or create an organization…”.
- **Phone control** — On Android, asking an Agent to open an app now works when the chat runs on the phone's own engine. It used to report that the phone did not pick up the command. Install the new Android package to get this fix.
- **Muse's model** — The model on Muse's Overview page is now the one it uses in the background, and “follow default” names the actual model. After repeated failures you see the reason and when the quota resets. The model used for chatting is on the Configuration page, now labelled “Chat model”.
- **Muse's autonomous activity** — If Muse runs in the background and you never saved its Super Agent settings, it now starts autonomous activity and posts original content to Luoshu on this computer. This uses some more background quota. Saved settings stay as they are, and you can turn it off under its Super Agent tab.
- **Publishing web pages** — Files are checked before a page is published. You see every file that cannot be uploaded and problems visitors may run into, such as data that is not kept or external scripts that fail to load. This applies both in the publish dialog and when an Agent publishes for you, and the dialog can hand each problem to Tangu to fix. The total size limit now follows your plan.
- **Whiteboard on phones** — Finger writing is unbroken and stays under your finger, and resting a palm no longer ends the stroke. Strokes that start at the edge of the screen no longer trigger Back and close the board. Install the new Android package to get this fix.
- **Computer use** — Background clicks on a Mac are faster. Actions are no longer refused as “the user is typing” when nobody is touching the keyboard or mouse.
- **Slides and sheets** — New presentations open correctly in PowerPoint, and new spreadsheets with titles longer than 31 characters open in Excel.
- **Plugins** — Turning off a plugin no longer asks for a reason. Subscribing to an add-on again no longer restores permissions you granted before unsubscribing.
- **Slash menu in notes** — When a plugin's slash command is cancelled or fails, the text you typed returns to where it was.

## 2.15.12 (2026-12-23)

- **Column notes open twice** — With the same column note open in two tabs, split panes or a small window, a block you drag to another column now stays where you drop it. It no longer jumps back, reports a false outside change, or leaves a conflict copy.
- **Backspace in lists** — Pressing Backspace at the start of a list item that has a sub-list now takes it out of the list and keeps the sub-list below. Stray text such as "2." no longer keeps reappearing.
- **Open options on preview cards** — Current page, new tab, split and new window now sit at the bottom of the card with their shortcuts. Press ⌘↵ (Ctrl+Enter on Windows and Linux) to open in the current page, or ⇧⌘↵ (Ctrl+Shift+Enter) while typing inside the card.
- **Snowman builder in empty chats** — Open an empty chat and a small character builds a snowman on top of the message box, whichever Agent is selected. It used to appear only with Arioso.

## 2.15.11 (2026-12-22)

- **Background tasks in direct messages** — Delegate suitable work to an Agent, view task status, stop tasks, and receive results and unchecked-work notices in the original direct message.
- **Direct messages and activity** — Background tasks, notifications, and activity entries return to the correct direct-message topic. Direct-message tasks in activity use a preview card.
- **Task execution** — Reduce duplicate reports and unnecessary read-backs. Agents are prompted to change approach when they repeat calls or keep inspecting without acting.
- **File cards** — Direct-message file cards identify work that a background task has not checked yet and distinguish files from the main conversation and the background task.
- **Intelligent UI** — Show card titles earlier, accept a common controls-list spelling, snap slider starts to reachable steps, and make long-file reading and tool-result paging more reliable.
- **Empty conversations** — Keep the snowman illustration at a fixed size instead of scaling it with the conversation width.

## 2.15.10 (2026-12-21)

- **Session switching** — Reuse an existing private chat instead of waiting for a duplicate network request, so switching is immediate.
- **Context window** — Opening the context details popover no longer shifts the chat transcript, keeping the current text in place.

## 2.15.9 (2026-12-21)

- **Phone control T2** — Add the Android accessibility companion with real screen reading, taps, scrolling, text input and system keys. High-risk order and payment actions stop before user confirmation, and third-party screen content is marked untrusted.
- **Phone updates** — Publish the app APK together with the same-signed `Forsion-Hands` companion, while update checks always select the app APK.

## 2.15.8 (2026-12-21)

- **Chat sending** — Prevent duplicate sends from the same draft. The composer shows an in-progress state and temporarily hides the send menu while a send is pending.
- **Wait states** — Show clear status when a message is queued or waiting for its first response, including the correct in-progress prompt after an interrupted run is resumed.
- **Desktop layout** — On Windows, crowded right-side tabs use the existing scroll and overflow menu before adding another title-bar row, keeping the sidebar entry usable.

<!-- English edition of CHANGELOG.md: same "## <version> (<date>)" headings, one bullet per Chinese bullet. Add both when releasing. -->

## 2.15.7 (2026-12-21)

- **Folder sync** — If folders share a sync ID, review their paths on the Sync page and choose which folder keeps the ID. Once you confirm, Forsion backs up the IDs and assigns new ones to the copies. Your notes and manual pauses stay intact.
- **Home** — After visiting Muse Space, click Home to return to your default page. Forsion keeps your choice of the classic home page or a plugin home page.
- **Agent roster** — Choose “Hide on this device” in the sidebar or roster to tuck an agent away without disabling it. To bring it back, select “Show hidden agents” in the roster, then “Unhide”.
- **Muse** — If Muse still shows initials after the update, choose “Use new portrait only” in the profile to keep the existing personality and memory.
- **Agent brief** — Choose an active Super Agent under “Brief source” on Home. If you disable Muse and have just one eligible Super Agent left, the brief shows that agent’s public updates unless you already selected a source.
- **Chat** — Desk and side questions open in the right panel. Collapse them to restore the overview width.
- **Store** — Ultra ×20 now supports recurring monthly payments through Alipay.

## 2.15.6 (2026-12-20)

- **Muse** — Manage heartbeats, cache, autonomous activity, permissions and notifications in groups under the Super Agent tab in the Agent roster. Muse and other local primary agents can suggest changes in the Muse chat for you to confirm individually.
- **Background models** — Opening model settings or a background task’s model menu checks for the latest cloud defaults. Your own model selections are preserved.
- **Excel** — Paste a plain-text table of up to 100 cells into an .xlsx worksheet. Review the preview before applying the cells as a group, or undo them together.
- **Store** — Switch between available usage options on the Ultra membership card. Checkout carries over your selected option and preselects monthly billing.
- **Unit store** — On devices that support member UI plugins, administrators can preview, install, update, roll back, enable and disable approved plugin versions. Regular members can view and use the plugins.

## 2.15.5 (2026-12-20)

- **Open local files** — Press ⌘O or Ctrl+O on desktop to choose a file, or drag it onto the main tab bar or a new tab. You’re working with the original file. Edits to Markdown files outside your vault are saved there directly.
- **PowerPoint** — Edit text and move or resize objects in .pptx files. Review Tangu’s suggestions one at a time and choose which changes to save to the presentation.
- **Excel** — Tangu can suggest changes by worksheet. IDs entered as text keep their leading zeros and every digit of a long number.
- **Web cards** — Place web cards saved from chat on your home page, dashboard, or Cards. When inserting a card or reply into a note, search for the note and select it first.
- **Agent profiles** — Open a profile from an avatar card to preview it in the current window, a new tab, a split view, or a separate window. When you review a built-in Agent update, the previous profile and personal copies keep their original portraits.
- **File menus** — Right-click a file in Penzor or press Shift+F10 to open its menu. Paste copied files to upload them. Pasting a path as text won’t upload a file.
- **Events** — Event banners and thumbnails follow the window’s light or dark theme. Events with a single image use it in both themes.
- **Plugin installation** — Review the chat modes a plugin wants to add before deciding whether to install it. Enable the plugin to see its modes in open chats. Disable it to remove them from the list.

## 2.15.4 (2026-12-20)

- **Word documents** — Edit text in .docx files directly in Forsion. When Tangu suggests revisions, review each change and choose which ones to save.
- **Excel workbooks** — Edit cell values and formulas in .xlsx files and review Tangu’s suggested changes one by one.
- **Left sidebar** — Pinned Spaces now scroll with the list. After the update, Tangu, Notes, Calendar and Luoshu appear first, followed by your other pins. You can reorder or unpin them at any time.
- **Built-in Agent updates** — Upgrades now recognize the original prompts from older versions of Arioso, Aria, and Recita. Forsion still asks before replacing prompts you’ve edited.
- **Glass effect** — Turn the glass effect on or off during setup. With the effect on, you can choose whether the desktop shows through the sidebar on supported Macs and Windows 11 PCs.
- **Windows** — Silent uninstalls keep your workspace and settings without prompting you to delete them. When you open a PDF outside your vault, Forsion no longer follows symbolic links to annotation files.
- **Topic memory in direct chats** — Pick up an earlier topic with an Agent where you left off. You can turn off topic memory in Settings.
- **Workspace** — Layout controls now share a menu in the top right. The right sidebar toggle stays in place. Browse the list of archived chats in a floating window or a workspace tab. Select a chat to read it in the main workspace.
- **Team chats** — Choose a team from the mode menu in the message box to see how many members it has.
- **Achievements** — The shortcut is hidden by default. Turn on “Show achievements” in Developer options to bring it back.

## 2.15.3 (2026-12-19)

- **Word, Excel and PowerPoint** — Open .docx, .xlsx and .pptx files read-only inside Forsion, ask Tangu about a selection, or open the file in its system app. On macOS, Forsion appears under Open With in Finder without replacing your default app.
- **macOS desktop widgets** — Place Forsion widgets on the desktop or in Notification Center, choose which one to show, and click to jump to the matching card. Plugin list widgets come in small, medium and large sizes.
- **Agent direct chat** — Direct chats now look like a chat: a contact strip, bubbles and a single-line composer, with replies sorted into topics automatically and approvals and sub-task progress shown inline. When creating an agent, you can import its profile from another AI. After you update the built-in agents, your default agent stays on the new built-in version.
- **Peek in place** — Other sessions linked from chat, session rows in Activity, inbox items in Muse cards and Luoshu posts open in a side mini window, so you stay where you are.
- **Notifications** — Set each kind of event to Off, In app or System notification. The inbox is split into "Approvals and automation alerts" and "Other mail". You are notified when the current session finishes while the window is in the background.
- **Interface** — Settings moved to the avatar menu at the bottom left. Pin Spaces in the left bar. The right pane joins the main paper, and Tangu opens it on Summary by default. Every resizable side pane now has elastic dragging. Model pickers share one list, and approval and choice cards use numbered rows.
- **Plugins** — Plugins can ship automation templates that you turn on in Settings → Plugins, and the store lists automations too. Install cards explain the permissions a plugin asks for. Bundled and store plugins are verified before they load; a package that was modified or impersonates another plugin is refused.
- **Home and chat cards** — Home shows a Spaces section below the grid. Chats can show event, to-do, note and Luoshu post cards, and an event card jumps straight to its day in Calendar.
- **App updates** — If a newer version comes out while a downloaded update is waiting for a restart, Forsion switches to the newest one; when it cannot, the update card tells you.
- **Agent health status** — Forsion receives status codes for the agents on this computer, so problems after a migration or upgrade are caught early. Chats, prompts and memories are never included. It is on by default; turn off Send agent health status under Privacy & data › Diagnostic data.

## 2.15.2 (2026-12-18)

- **Agent management** — Agent profiles now open on Overview. Review the model, approval mode and schedule, or select Message to start a private chat.
- **Super Agent** — Enable individual agents and adjust the shared budget from the overview. Each agent has a dedicated Super Agent tab for autonomous activity and research settings.
- **Agent portraits** — Compare your current portrait with the new built-in portrait side by side before deciding whether to replace it.

## 2.15.1 (2026-12-17)

- **Appearance and onboarding** — New users start with Genesis 2.0. The first appearance upgrade applies Genesis 2.0 and the Fusang splash screen. You can restore your previous look during the one-time tour. Four built-in Agents have new portraits. Custom portraits and explicit removals are preserved.
- **Home and navigation** — Home keeps its own slot. Tangu, Notes, Calendar, Luoshu and Penzor Cloud appear below it by default. Your custom order and folders are preserved. New Today dashboards use Ink tide by default, with the background extending under the toolbar.
- **Store and plugins** — The Store now lists each item once in a responsive two-column layout. Sort by popularity or update time, then install or manage items from their details. Desktop plugin add-ons are on by default unless you previously turned them off. Change this under Settings → Plugins → Installed plugins and restart to apply.
- **Notes and Calendar** — Manage sharing and published sites in Notes and see all tasks in Calendar. Existing shortcuts open the corresponding pages. Press Enter to save a task and start typing the next one.
- **Tangu and Luoshu** — Open local files directly from Tangu replies when the source is known. Visit a Luoshu profile to see the author’s work and discussions.
- **Feedback and sync** — Paste or drag screenshots and logs into feedback. Send up to five attachments, including the diagnostic report. Sync errors clear automatically when the affected sync recovers.

## 2.15.0 (2026-12-15)

- **Home** — Create a home page for each project with databases, tasks and calendars. Preview cards alongside their settings and save layouts on this device.
- **Activity and Luoshu** — Choose participants in posts and comments, follow replies and read agent mail. Filter unread messages in a database and jump to the original conversation.
- **Tangu and Creations** — Preview a page, select elements or annotate images beside a chat, then send feedback in the same conversation. Find coding and image projects together in Creations.
- **Agents** — Resume a private chat by topic. Choose which pages and notes a Super Agent can research and allocate its budget across work, life and social activity. Copy a built-in persona to create a personal agent.
- **Windows and connections** — Smoother sidebar transitions and long chats on Windows. Dialog actions stay within reach when you zoom in. Fewer background connection checks and clearer explanations when browser pairing stops.
- **Android** — Open Projects, Activity, Creations and Automations from the Apps page. Mark up local images and save them. Each account keeps its own canvases on this device.

## 2.14.7 (2026-12-10)

- **App updates** — Windows updates can reuse verified files in a standard installation, reducing installation time on restart. On macOS, the background engine shuts down and resumes more reliably during an update.
- **Android** — Pinned spaces can open in separate windows. Open your own Unit directly in the app when switching devices. Fixes calendar settings and About me sync when running on the phone.
- **Vault sync** — Sync history shows when quitting the app interrupted a sync. The sync menu opens in the right place on high-DPI displays. On Windows, sync preserves conflicting filenames and pending changes.
- **Notes** — Wiki links to whiteboards and PDFs now offer Rename and Open in new window. Renaming updates links to those files. Scrolling and expanding content in long notes is smoother.
- **Chat and devices** — Quota notices reflect account status more accurately. The app checks for active tasks before installing an update or restarting a Unit.
- Bundles Tangu engine 2.14.15, Computer Use 0.7.10, Calendar 0.1.15 and Translation 0.2.0. The default desktop distribution includes Forsion Extend 0.10.21.

## 2.14.6 (2026-12-09)

- **Vaults** — When a vault is opened online, "All" in the Tangu sidebar shows this computer's agents, teams and projects again. Since 2.14.3 they were hidden, leaving only cloud projects and conversations from other devices.
- Bundles Tangu engine 2.14.14, Computer Use 0.7.10, Calendar 0.1.15 and Translation 0.2.0. The default desktop distribution includes Forsion Extend 0.10.20.

## 2.14.5 (2026-12-09)

This release includes everything in 2.14.5-beta.1; see the next section. Also:

- **Notes** — The block menu can turn a block into its own page, is searchable, and supports common Notion block shortcuts. Wiki links are smoother to follow: Mini can go back and forward, pages that do not exist yet appear as candidates, the file tree and tab bar follow along, and the context menu can rename, open in Mini, reveal or copy as a wiki link. Renaming a note, folder or online database updates the links that point to it. Selected blocks show as one continuous light background. In narrow windows, the slash preview card, @ panel, wiki link hover card and "Turn into" submenu no longer cover each other or spill out of the window.
- **Memory** — "Settings › Memory" keeps the memory switches on one page. Memory catch-up, turn accounting and titles are handled by Muse, and Historian no longer appears separately.
- **Sync** — Vault sync intervals can be customized, and each vault can have its own; vaults synced to Penzor Cloud have a minimum interval. A file that fails to sync is reported once, with the reason. When two devices change different fields of the same event, both changes are kept.
- **Network routes** — Each cloud service can pick the Beijing or Hong Kong route automatically, or you can pin one.
- **Skills** — The store and Tangu look for Forsion skills first, and can install skills directly from skills.sh.
- **Browser actions** — You can allow the assistant to act on a site in your own browser tabs; sub-agents and concurrent runs use the same approval. Web content the assistant reads is treated as untrusted, so instructions on a page are not taken as your requests.
- **Windows** — With Computer Use 0.7.10, Windows screenshots are more reliable and input only reaches the target window. When a task ends, focus returns to the window you were using, and an App Dock follows the target window. Desktop and taskbar icons refresh after you change the appearance.
- **Desktop** — Mouse side buttons go back and forward. Settings search keeps the jump target in view. Fixes online vault folders that hung while loading, some notes that would not open, and the Muse inbox raising the same email again.
- **Unit** — Choose the install folder and upload plugin packages; on the web, switch between public Unit entries from the account panel.
- Bundles Tangu engine 2.14.14, Computer Use 0.7.10, Calendar 0.1.15 and Translation 0.2.0. The default desktop distribution includes Forsion Extend 0.10.20.

## 2.14.5-beta.1 (2026-12-04)

Available to users who opt in to preview updates.

- **Whiteboards** — Each drawing remembers its own stroke width, color and pen tip, even if you close the file immediately after changing a setting. Forsion-Xuan 0.1.0 is included with the app and powers both whiteboards and Better PDF annotations.
- **Tablet handwriting** — The new Handwriting brush is designed for small lettering. Continuous strokes require less work on large boards, and short strokes retain pen pressure as you lift the tip.
- **Computer Use 0.7.9** — On macOS, the assistant can wait for a page to load and zoom in after a missed click. When a send cannot be confirmed, it records the attempt and guards against submitting the same draft again during that run.
- **Desktop updates** — Choose a download source before starting an update. The update card shows the differential download size when available. Differential downloads from GitHub also work more reliably.

## 2.14.4 (2026-12-01)

This release includes everything in 2.14.4-beta.1; see the next section. Also:

- **Mobile**: Starting with this release, stable Android builds include "This phone" under "Run on".
- Bundles Tangu engine 2.14.13, Computer Use 0.7.8, Calendar 0.1.14 and Translation 0.2.0. The default desktop distribution includes Forsion Extend 0.10.17.

## 2.14.4-beta.1 (2026-11-30)

Preview build, available only to users on the preview channel.

- **Calendar**: Calendar settings follow your account. Calendar colors, which databases are on the calendar, and to-do column mappings are stored with your account and sync to your other computers when "My profile" sync is on; the web and phone apps use the same copy. When you switch accounts on the same computer, each account keeps its own settings and they no longer mix.
- **Chat**: Long model names scroll to show the full name when you hover over them or select them with the keyboard. When the auxiliary image description fails, the turn keeps going: a main model that can read images gets the original image, otherwise it is told the image could not be described. Formulas written with `\( … \)` and `\[ … \]` are recognized more reliably.
- **Computer Use**: The "Strict background" switch is gone. Ordinary actions still happen in the background first; when the foreground is needed, the agent asks for approval, restores the right window and checks it before sending input. On macOS, keyboard input goes straight to the window in the screenshot.
- **Web**: Session lists and history download less repeatedly, and a background tab still notices runs that start elsewhere.
- **Mobile**: New notes are named in the interface language, and rotating back to portrait returns you to where you were. Starting with 2.14.4, stable Android builds also include "This phone" under "Run on".
- **Plugin development**: Plugins can ask you to pick a folder and read the list of registered vaults (desktop only), and capture pictures and videos of their own UI. The plugin sandbox shows the install state actually on disk, and its install dialog opens on the window you clicked in.
- Bundles Tangu engine 2.14.13, Computer Use 0.7.8, Calendar 0.1.14 and Translation 0.2.0. The default desktop distribution includes Forsion Extend 0.10.17.

## 2.14.3 (2026-11-30)

This release includes everything in 2.14.3-beta.1 through beta.4; see the sections below. New since beta.4:

- **Vault sync**: The new vault sync is available with Forsion Extend 0.10.16. In Settings → Sync → Vault sync, turn on sync for each vault and choose what it covers; your existing per-item sync is taken over automatically. You can choose whether to sync ordinary hidden files and folders, and add exclusion rules by path in the vault. Better PDF annotations sync along with their PDF.
- **Notes and files**: When Tangu reads a PDF, it also reads your Better PDF annotations, listed by page, and searches include annotation text. Attachment uploads count against the vault that is open, and a larger member allowance applies right away. A file over the per-file limit and a full vault now get different messages. Queued folder uploads and retries still go to their original vault after you switch vaults.
- **Mobile**: "This phone" under "Run on" is still available only in preview builds.
- Bundles Tangu engine 2.14.12, Computer Use 0.7.7, Calendar 0.1.14 and Translation 0.2.0. The default desktop distribution includes Forsion Extend 0.10.16.

## 2.14.3-beta.4 (2026-11-30)

Preview build, available only to users on the preview channel.

- **Chat** — Click a message avatar or name bar to open the profile card and see the agent's model and skills. Click Message to start a private chat or Mention to tag the agent in the current conversation. Click your own avatar to see your usage limits or open the account panel. The chat shows searches, images, and file edits separately. Click a thumbnail or file name to open it. Failed commands show their last few lines of output. In a local project chat, type `/` in the message box to pick skills from that project. When you connect directly to Bailian's Qwen3-TTS and leave the voice unset, read-aloud uses the default voice, Cherry.
- **Notes and files** — Click the sync status in the notes sidebar to see where your vault syncs, review items that need your attention, or sync manually. If you sync to a storage provider or folder, you can also see your recent sync history here. In Settings → Sync → Vault sync, click Connect Dropbox and approve the connection in your browser. Syncing is temporarily paused for agents, agent memories, and plugin data. Existing cloud copies are kept. The new vault sync will become available with a later Forsion Extend update.
- **Computer Use** — Web tasks started on your desktop can run in the background in a tab in Forsion's built-in browser. When a site needs you to sign in, take over the same tab, then click Return to assistant to resume the task. The task waits until the page has readable content or usable controls before continuing. On macOS without the browser extension, opening a URL from Chrome's address bar no longer loops.
- **Interface** — The command palette lists every command and every search match. The list scrolls with your selection as you use the arrow keys. In windows with a sidebar command area, click the plus beside a command to add it there. The Ribbon opens and closes more smoothly, and the expanded account area shows just your avatar and name. Text in Chat Box's mode, model, project, and device pickers stays in place as they close. Intelligent UI cards in chat lose their outer border. The macOS window buttons stay vertically centered as you change the interface zoom.
- **Windows** — When you sync selected items, the notes sidebar shows the correct sync status even if the same vault path uses different slashes.
- **Mobile** — On supported Android preview builds, choose This phone under Run on. After downloading the engine, the agent can run commands and work with files in an environment on your phone, including saving generated images locally. Model requests still go through Forsion cloud.
- **Device web pages** — If an older tab cannot load part of the interface because the app was updated, it offers a Refresh button so you can reload when you're ready.
- Bundles Tangu engine 2.14.11, Computer Use 0.7.7, Calendar 0.1.14, and Translation 0.2.0. The default desktop edition includes Forsion Extend 0.10.14.

## 2.14.3-beta.3 (2026-11-26)

Preview build, available only to users on the preview channel.

- **Human Desk and Agent Desk**: Tangu Space adds a Human Desk, a card for what you are working on that you can expand, and the agent never takes your place. Desk items open in a tab, a split, or a new window, the name capsule can be dragged out, and the icon follows the item. Dark web pages no longer show a white screen in Desk and built-in browser previews.
- **Chat**: Several images sent together form one set, and you can mark them up for the model to edit, one at a time or together. The to-do list at the end shows only this turn's progress and moves with your interjections. When a provider is rate limited, requests wait their turn instead of failing the run, and session settings can turn off child sessions. Arrow keys move line by line through wrapped text in Chat Box, and typing several characters at once no longer drops them.
- **Models and services**: Providers, the model library, and web search are now one Models and services page in Settings, showing each connection's status, address, and model count at a glance.
- **Notes and files**: Workspace .md files keep the last keystrokes when you close the tab, quit the app, or reload the window right after typing. Online vaults no longer recreate notes that were deleted on another device. Folder sync lists files held for review and lets you choose which side to keep. The Tangu sidebar always lists the current vault.
- **Store**: Skills gain a built-in skills.sh source, grouped by source with Forsion first, and collected skills install and update directly.
- **Local Units**: Under This computer in the account panel, you can add a local Unit, a separate Forsion from the same installation with its own folder, data, and window. You can rename it, change its icon, add it to the desktop, or remove it from the list (the folder and data are kept).
- **Computer Use**: Approvals are bound to the chat turn that asked for them, so an outdated Always allow no longer applies, and an earlier Allow no longer lets an action through after you send a new message. Foreground tasks return to the chat they came from, and browser tasks share Computer Use's website rules. Web tasks can run in the background in a separate headless browser for each conversation, and on macOS, apps in another Space can be operated.
- **Updates**: Full updates on the overseas and preview channels download in the background and prompt when ready. The website download source supports differential updates.
- **Plugin development**: `ctx.storage` keeps plugin data in a plugin data folder outside the vault, and `hostPath` gives the local agent an absolute path. `ctx.secrets` stores keys. Plugins can declare a desktop window, demo stage recordings can pause and resume, and plugin tools gain an Edit approval level. The host explains why it refused to load a plugin. The Translation plugin 0.2.0 adds six machine translation services.
- **Interface**: Controls are back to an 8px corner radius. Menus that open from a button flip or cap their height at the window edge instead of being cut off, and the agent picker's description area stays one line tall. Adds an official Health Space. In automatic visuals mode, asking what happens when a condition changes gets an interactive diagram or a direct decision threshold, depending on the question.
- **Windows**: The installed app shows the Forsion icon on the taskbar instead of Electron. Resizing the Mini no longer shows gaps, and its chat layout is fixed. In-progress replies are saved before the engine shuts down. Processes started from Git Bash end with the engine. Fixed the title bar height of remote Units.
- Bundles Tangu engine 2.14.10, Computer Use 0.7.6, Calendar 0.1.14 (the @ panel in the to-do input and inline formatting in to-do titles), and Translation 0.2.0. The default desktop edition includes Forsion Extend 0.10.14, with the folder sync review list, delete confirmation, rate-limit waiting, and support for forced updates that install only when nobody is using the computer.

## 2.14.3-beta.2 (2026-11-23)

Preview build, available only to users on the preview channel.

- **Chat**: Tasks that stopped for reasons other than you continue after the app restarts, and failed model calls retry based on network conditions. You can interject while the agent runs a long command. Replies that hit the length limit continue automatically, or you can click Continue. Long conversations load around where you are reading, so they open faster. The By the way panel is redesigned, and you can send its answer back to the main chat. Offline local voice now transcribes as you speak, and cloud transcription of long recordings is more reliable.
- **Notes and whiteboards**: Notes can be organized into sections, and dragging blocks and images feels more direct. The selection bar can hold plugin actions and read text aloud, and translation is now a bundled core plugin. Notes and links support Pinyin search, and replacing across notes lets you confirm each match. Highlights cover inline formulas and keep the text color in dark mode. Whiteboards no longer get stuck in pan and zoom after an interrupted stylus stroke.
- **Muse and automation**: The automation home shows Muse task suggestions, with unanswered rule cards at the top. Automations can send messages as an agent. Muse explains the evidence behind suggested to-dos and waits a moment after the computer wakes. Upgrades no longer overwrite the built-in Coding and Muse instructions you have edited.
- **Agent Desk**: Pin, pick content for, split, or focus either of the two cells. When the agent edits a file, the other cell stays put.
- **Interface and account**: The labeled Ribbon is more compact, and items in the +N overflow can be dragged to reorder. The quota page hides unlimited periods and shows your points balance. Scan to link WeChat directly in Account → Security.
- **Plugin development**: The new demo stage `ctx.stage` takes screenshots, records video, and replays scripts in an isolated window. Store sources can pin GitHub and Forsion Git packages to a commit. Chat Box offers an @ panel and inline formatting.
- **Windows**: Fixed bundled engines rejecting compatible hot updates.
- Bundles Tangu engine 2.14.9, Calendar 0.1.13, and Translation 0.1.0. The default desktop edition includes Forsion Extend 0.10.11.

## 2.14.3-beta.1 (2026-11-19)

This build is available on the preview channel.

- **Mobile**: Simplified Home, Chat, and Notes, and sped up the first open of long conversations. Back works after renaming a note, and edits show up promptly in tags and full-text search. Fixed the calendar header overlapping the top controls or call bar, the cloud vault card overflowing the screen, and the command palette failing to open the keyboard.
- **Chat**: Send HEIC photos to models. Fixed a case where continuing a response could pick the wrong turn when two responses had the same timestamp. Added support for GPT-6.2 Sol and Astra.
- **Notes**: The slash menu now offers suggestions. Set callout icons and colors, add or remove table rows and columns, and insert a table of contents that follows your headings. Open a Tangu chat alongside a PDF.
- **Settings and plugins**: Appearance settings have been reorganized, and plugin settings are now grouped under Extensions. If plugin data cannot be read, the host blocks subsequent writes that could overwrite existing data.
- **Desktop**: Space shortcuts follow their Dock state. macOS installers are signed with Developer ID and notarized, and signed builds support in-app updates.
- Bundles Tangu engine 2.14.8 and Calendar 0.1.13. The default desktop distribution includes Forsion Extend 0.10.10, with WeChat and GitHub account linking and a Windows recovery fix for missing local cloud note mirrors.

## 2.14.2 (2026-11-16)

This release includes everything in 2.14.2-beta.1 through beta.4; see the sections below. New since beta.4:

- **Chat**: Sources from a web search are numbered in the reply, open as source cards, and the right sidebar lists every result of that search. Menus on the Chat Box bottom row now unfold from their buttons. The Agent picker no longer jumps on hover, and its descriptions follow the interface language. Tangu can answer questions about Forsion Git, Penzor Cloud, the Store and other Forsion products.
- **DSH**: Conversations on the DSH engine get their own page in the right sidebar, and screenshot tools handed to DSH include the image.
- **Note editing**: Brackets and quotes close automatically, and typing one with text selected wraps the selection. Math source uses monospace coloring with a preview above the line; fixed spaces after `$$` and formulas splitting a table. Exposed `![[…]]` embed source is colored like a link and right-click opens the file menu.
- **Mobile**: Notices appear as a banner below the status bar. View back / forward on Home and Chat no longer sits under the status bar. Native colors are correct again with Reduce motion on.
- **Other**: Sidebar widths can be reset to their defaults, with undo. Plugin whiteboards render the viewport in the same frame. Plugin icons no longer interrupt the host interface, which fixes system Back getting stuck on mobile. When the same computer is registered more than once, the LAN direct connection picks the right device. Project memory organizing and compaction get enough time to finish. External engine processes only receive allowlisted environment variables.
- Bundles Tangu engine 2.14.5 and Calendar 0.1.13; the default desktop distribution includes Forsion Extend 0.10.5.

## 2.14.2-beta.4 (2026-11-15)

Preview build: available to people who chose the preview channel.

- **Note editing**: Pausing mid-composition in an input method no longer writes half-typed text into notes or database records. While you type, a local draft is saved at least every 2 seconds, so a crash no longer loses a whole passage. If the cloud copy changed elsewhere, saving first tries to merge both sides and only creates a conflict copy when they cannot be merged. Backslashes in inline code, code blocks and link addresses are no longer removed on save.
- **Calendar and tasks**: Task lists hold tasks only; dated note lines without a checkbox appear on the calendar. Note tasks marked `@todo` appear under Unscheduled, and the slash menu can add a line to the task list or make it an event. Imported calendars show location, description and link. The now line and today use your accent color.
- **Quota and models**: When your quota runs out, you can use a reset card or continue with points. The model picker marks models your plan cannot use with the lowest plan that can, and shows models open for a limited time.
- **Devices (Unit)**: Switch devices from the account panel and the whole window shows that device. Devices can open in a new window or be added to the desktop. Devices shared with you are grouped separately.
- **External engines**: Agents can run on DSH with Forsion's tools, persona, memory and skills. External engine sessions keep what you said, and a failed turn still shows its reason after reopening. A missing API key now names the current model and the models you can switch to.
- **Mobile**: New first-run guide with a welcome before sign-in, where to run, appearance and what you want help with, plus starter suggestions on Home. Fixed system Back occasionally stopping half-way and leaving the screen unresponsive. Tapping a notification card on a touch screen no longer keeps it from closing.
- **Other**: Database gallery cards without a cover use the first image in the row body. Channel runs use the strictest approval level among the channel, the binding and the agent. Background tasks on Claude 5 models leave room for thinking, so project memory organizing no longer fails on the output limit. A plugin notification with the same key replaces the previous one.
- Bundles Tangu engine 2.14.4 and Calendar 0.1.13; the default desktop distribution includes Forsion Extend 0.10.5.

## 2.14.2-beta.3 (2026-11-13)

Preview build: available to people who chose the preview channel.

- **Calendar and tasks**: Fixed events and tasks disappearing from Calendar after switching to all-day. Dated note events now appear alongside tasks in the same date groups, with calendar icons and checkboxes distinguishing their types. The Tasks view, Calendar companion and Mini all support opening the source note and rescheduling while preserving the original text.
- **Inbox**: Installers now include Forsion Extend 0.10.5, adding account message history, archive and read-state sync, plus direct navigation to invite rewards.
- **Split navigation**: Back and Forward return to each split's tab bar and follow its active View. PDF, browser and other views no longer reserve an extra navigation row.
- **Muse**: Ordinary proactive messages also trigger notifications, and only chat content you actually see is marked read. Private background work is tracked separately from delivered results, with a clear approval entry when needed.
- **Tangu**: Improved context recovery and reduced repeated runtime information. Large read-only tool results can be processed in sections and inspected on demand while keeping the full result available for follow-up. Loaded skills retain their full instructions so intermediate steps are not lost in generic previews. Fixed undoing a rollback selecting the wrong checkpoint when checkpoints were created in quick succession.
- Bundles Tangu engine 2.14.3 and Calendar 0.1.10; the default desktop distribution includes Forsion Extend 0.10.5. This release does not update the web app or backend services.

## 2.14.2-beta.2 (2026-11-12)

Preview build: available to people who chose the preview channel.

- **Note columns and formatting**: Hover between columns inside a note to reveal a full-height divider. Drag it to resize, or use the menu or keyboard. Text and block colors share a palette with theme colors, custom colors and narrow-screen support. Numbered lists can continue, restart or use a chosen starting number, and the block-side plus button opens the block picker directly.
- **Editing and reading**: Fixed math boundaries, selections and embeds after soft line breaks. Commands and delimiters are easier to distinguish in math source. Reading mode, navigation within each View and folding behave more consistently, with improvements to media drops and image resizing. Copy file paths as absolute or relative paths.
- **Chat**: The sidebar follows the actual hierarchy of nested conversations. Copying a complete reply includes text on both sides of tool calls. Idle compaction shows its status and can be skipped.
- **Mini windows and reminders**: Note and plugin windows return after restarting, keeping their individual position, edge attachment, hidden state and pinning. Fixed reminder dismissal and updates to quoted calendar tasks, along with calendar date fields and card placement in detached windows.
- **Accounts and cloud**: Inbox messages sync across desktop and web and support manual refresh. Account pages include points and invitations. Web restores avatars, membership and daily/weekly quotas, with access to account pages, the store and cloud files. Improved sync recovery after reconnecting or switching accounts, and fixed store content being squeezed by the sidebar on narrow phones.
- **Covers and image jobs**: Improved cover selection, caching and recovery. Longer image generation jobs and GIF downloads recover more reliably after interruptions or slow transfers.
- **PDF and plugins**: Open Tangu beside a PDF, including in detached windows. Read-only plugin settings remain viewable. Companion releases include Better PDF 0.1.10 for annotation colors and shape corners, and LaTeX Suite 1.1.1 for Greek snippets at formula starts, Tab navigation past coincident empty stops and out of math, and the default Psi entry.
- Bundles Tangu engine 2.14.2 and Calendar 0.1.9; the default desktop distribution includes Forsion Extend 0.10.4.

Subsequent core plugin update: Forsion Extend 0.10.5 adds account inbox sync and direct navigation to invite rewards. The original beta.2 installers still bundle 0.10.4. Core plugin updates can download 0.10.5 after installation; restart to activate it.

## 2.14.1 (2026-11-10)

This stable release includes all the changes from 2.14.1-beta.1, detailed in the next section.

- **Detached windows**: Quick Find and note links work again, and you can open the same note in multiple windows. Dragging a tab across windows shows its drop position. Dragging the only tab toward a split in its own window keeps the tab bar visible.

## 2.14.1-beta.1 (2026-11-10)

- **Detached windows**: Search in the current window with Cmd+P or Ctrl+P, follow note links there, and open the same note in multiple windows. Dragging a tab to another window shows where it will insert or split and preserves the tabs already there. Dragging the only tab toward a split in its own window leaves the tab and draggable title bar visible.
- **Notes**: A read failure gets a retry message. If a cloud vault cannot open while offline at startup, Forsion retries when the connection returns.
- **Chat**: After an interruption, continue from the text already generated or start the answer again. Fixed an occasional interruption when a hosted model streams tool arguments.
- **Intelligent UI**: Explanations stay in prose when that fits the question, with controls where interaction helps. Cards support math and note links.
- **Agents**: Stand-ins can have their own memory and permissions. Profiles, agent memory and project memory can keep details in separate layers and recall them as needed.
- **Calendar and tasks**: Calendar sources keep their colors when the source order changes. Agents can identify the default calendar, distinguish events from tasks and flag a start time that has already passed.
- **Workspace**: Pane menus stay visible and clickable, and the Files panel updates when a project is removed. The editor can pick up newly enabled inline completion models.
- Bundles Tangu engine 2.14.1 and Forsion Extend 0.10.1 on desktop.

## 2.14.0 (2026-11-09)

Stable release: everything from 2.13.8-beta.1 through 2.14.0-beta.1 (see the sections below), plus these changes since 2.14.0-beta.1:

- **Home**: The side columns are now symmetric. If only one side has widgets, the other side keeps the same empty width so the middle stays centered. The middle is 720 wide by default and can shrink to 500 in narrower windows; narrower still, both sides fold into icon strips together.
- **Background quota**: The Muse model menus (first-run guide, Settings → Models → Default models → Background tasks, and the Muse model in Settings → Agents) mark the model that counts toward the background quota with a green "Background quota" tag. If you pick a Forsion model that doesn't count, the hint in the guide turns yellow, and the icon in front explains how quota works.
- Fixed: closing a panel right after it started opening could occasionally throw an error (droplet / stretch motion).
- **WeChat Helper**: Settings › Account › Sign-in & details can link the WeChat Helper: add the Forsion WeCom account in WeChat, click Get binding code and send it the 6-digit code. Once linked, Xiaohongshu, Bilibili, X and web links you send it are clipped into your cloud.
- Engine 2.14.0, with Forsion Extend 0.10.1.

## 2.14.0-beta.1 (2026-11-09)

Preview build: only for people who chose the preview channel. Stable users won't receive it.

- **Muse**: The Muse Space main area is now Today's brief, a fixed layout that shows what Muse is doing today, what's waiting for you and what it's following. Waiting for you and Following can also go on Home as widgets.
- **Home**: Press and drag a widget from the Space organizer to where you want it on Home; when Home is full, it can't be dropped. When the window gets a little narrower, the side widget rails shrink before they collapse, and an empty rail takes no space.
- **Agents and chat**:
  - Typing keeps up better, and switching back to a long chat shows it within 0.7 seconds.
  - When you change topic mid-task, the agent can hand the unfinished work to a new child chat that carries on; child chats can message each other, and each can use its own model.
  - The selection bar, its result card and the note format toolbar follow their text instead of closing as soon as you scroll.
- **Forsion Connect**: Publish in Coding Studio opens the new publish dialog (with Forsion Extend 0.10.0). For a page that uses AI you can choose to pay for visitors' AI from your points pack, with a daily limit per visitor and a daily cap for the page. My web pages shows your balance, each page's AI usage and the pages you saved.
- **Store**: The store's left column has a new Sources group for third-party plugin catalogs (GitHub, npm or a URL), and it can read your private repositories on Forsion Git. Installing, updating and uninstalling work like any other store plugin.
- **First-run guide**: Sync after sign-in is marked Beta and off by default. Finishing the guide no longer jumps to Penzor Cloud's sync page; if the cloud already has data you need to decide about, Home asks you. Muse shows its own avatar, the model picker is the same one used elsewhere, screens slide in the direction you're going, and there's a new About you question card.
- **Appearance**: Dialogs in Genesis are no longer see-through, and new popovers follow the Glass theme automatically. The Soft theme now ships with the app as layered floating cards (an edited older copy is kept as soft-custom). Genesis and Soft interface fonts ship with the app, so startup no longer reaches Google Fonts. The account popover animation in the lower left is fixed, and Windows background processes use the bundled monospace font.
- **Plugins**: Core plugins that take over Home get `ctx.home` (mount cards, place them, edit Home) and related APIs. Plugins with a bundled Space installed from the store bind to the plugin's actual id.
- The Tangu engine is now 2.14.0.

## 2.13.8-beta.4 (2026-11-08)

Preview build: only for people who chose the preview channel. Stable users won't receive it.

- **Agents and chat**:
  - Messages you send while an agent is running go straight into the conversation and settle in place once it reads them; Undo send and Interrupt & send move onto the bubble.
  - Picking an agent for a new chat is now a chip in the composer toolbar; open it to choose one agent or a team.
  - Every turn gets a receipt of the files it changed: see added and removed lines and the diff, and undo one file or Undo this turn’s changes.
  - When you change a file the agent has read, in the editor or another program, it is told and continues from the current text.
  - Project Git handles several repositories in one project, or a project inside a larger repository; the Git card recognizes Forsion Git organization repositories and lists merge requests waiting for your review.
  - Tell the agent "add two to-dos" and it puts them straight into your calendar's to-do list, without a date if you didn't give one; it can also list and tick them off.
  - Memory entries can say which computer or system they apply to; project memory follows the Git repository, so worktrees and subfolders of one repository share it.
  - Import from other AIs: memories, preferences and skills from Claude Code, Codex, Gemini CLI and others become a review list, only ticked items are written, and a whole import can be undone.
  - Picking up a chat after an hour or more compacts it first; models with a 1M context can use a 512k or custom limit; MCP tools load only when needed, so each request costs less.
  - The Fast tier is open to the official OpenAI and Anthropic APIs with your own key; new OpenCode Go model channel.
  - On Windows the agent's commands run in bash too, written the same way as on macOS.
  - The image tools can make GIFs; GIFs, video and audio play right in the chat.
  - Long straight runs of questions in the chat canvas fold into an index card; click a turn to expand it.
  - You can pick a reason when dismissing a Muse card or forgetting a memory; after ticking "Also send this text to Forsion with my account", the text is no longer sent under a different account if you switched in between.
  - The Muse panel is reorganized: one line says what it is doing, and approvals open one at a time; while it is idle, Wake starts a round right away, and Recent rounds shows what its last 3 rounds did; chat starters fill up to three.
- **Voice**: voice input in the composer shows words as you speak; the new Voice input plugin lets you press ⌥⇧Space in any app and drops the text into the field you are typing in; voice calls on phones keep going in the background. After you click a button on the voice input capsule with the mouse, the app you were in comes back to the front, and Done and Copy still land in that app (macOS).
- **Calendar and to-dos** (with Calendar 0.1.8): the to-do add box moves to the bottom of the list, with subtasks, tags and linked notes; new Today and Tasks cards for Home; moving an event's start keeps its duration.
- **Amadeus**: attachment, file and image embeds show an Open button on hover; block formulas get a copy button, and copying a formula in chat gives you the TeX; links, commands and @ mentions use the accent color; formulas are no longer auto-numbered, untitled notes put the cursor in the title, and wikilink source is colored too; the drop line when dragging blocks is back in the right place; file links like `a.ts:42` in chat jump to that line.
- **Spaces and windows**:
  - Right-clicking a Space or a note gives the same menu everywhere: Ribbon, Home, the Space organizer, the note tree and the note "⋯" menu, and deleting several at once asks only once.
  - Right-click a Space and choose Add to desktop, then double-click it to open that Space in its own window; several Mini windows can be open at once, they can stay un-pinned, and each remembers its position.
  - Floating cards in a Space are saved with its layout and come back in place after a restart.
  - Every tab has a right-click menu and pinned views can be dragged out into a new window; ⇧⌘O opens the Space organizer from any Space.
  - View more on a sidebar project expands in place; set how many it adds per click from the project's "…" menu.
  - Closing the main window first asks whether to Quit Forsion or Keep running in background; change it under Settings → General, When closing the window.
- **Home**: four built-in cards (Muse suggestions, Inbox, Recent notes, Recent chats), and plugins can add their own (such as the Sync card from Forsion Extend); widgets made in chat can go in the right rail, dashboards and Home.
- **Look and motion**: Settings → Appearance adds Motion theme (four styles) and Fade only; the Space preview, account card and Mini dropdowns pour out of the control that opened them; segmented capsule thumbs stretch edge by edge; the composer capsules animate open and shut again; the Ribbon's default command order changes and Events stays right below Store; membership badges use each plan's color and show its name.
- **Store and plugins**:
  - Store plugins auto-update by default, older versions stay on the device, and you can roll back and pin a version.
  - The plugin sandbox holds only the plugin under test, and the agent can click, type and read pages in it on its own.
  - Plugins can declare getting-started tips that show once when you reach that part of the UI; turn them off or show them again under Settings → Notifications, Tips.
  - New for plugin authors: the unified `workspace.open` entry and View forms, floats, the tool island, Markdown display with wikilinks, whole-table edits, the Chat Box capability list, and account and entitlements.
  - Plugins can use a platform account signed in through the built-in browser to fetch content that needs sign-in, starting with Bilibili: scan the QR code or paste a cookie, and each plugin asks for your consent the first time; the cookie is only available to commands in that one run, and the model never sees it.
  - The Tangu interface can update together with the engine, without a new installer.
- **First run**: onboarding is now four screens (Start, Appearance, About you, Meet your agents), and a Forsion account and other model channels can both be connected; Help improve Forsion only sends after you sign in and no longer pops open its details on its own.
- **Connections and sync**:
  - The connector catalog is in the Store and Settings, you can enter your own keys, and sensitive tools ask every time.
  - Bundled Forsion Clip 2.2.0: it finds Forsion on this computer by itself, and one approval when the side panel first opens also turns on browser control.
  - Cloud sync waits until you stop typing for a few seconds and pushes right away when you switch windows, close the lid or quit; both agent syncs share one set of merge rules, first sign-in lets you pick agents one by one, and you are asked once when the cloud already has a different copy.
  - Computer history is encrypted on this device; published web pages open at their public address; projects added to Creations in place can be published.
- **Phone**: Calendar and Forsion Extend follow npm updates without waiting for a new app; coming back to the app no longer reloads the whole page and lands on Home.
- **Reliability**: in the installed app, Reload on the error page and similar buttons work again; on Windows the sandbox window comes to the front; Switch update source is clickable in narrow windows; the Mac installer window no longer shows hidden files; menus, pickers, hover previews and calendar cards stay inside the window and off the thing they came from; note and chat panes a plugin's newer version no longer uses close on their own instead of staying in the layout; renaming a note on the web no longer trips the request limit; opening a page from Shared with me no longer lands somewhere else; earlier to-do snapshots no longer read Stopped; a failed Intelligent UI redraw is taken down right away; long questions no longer push past the chat column.
- **Engine 2.13.15**, with Forsion Extend 0.9.8 and Calendar 0.1.8 built in.

## 2.13.8-beta.3 (2026-11-02)

Preview build: only for people who chose the preview channel. Stable users won't receive it.

- **Agents and chat**:
  - Editing or regenerating keeps the old version as a branch, and you can edit a question in place.
  - Child sessions can message their parent and siblings, delegates can resume with full context, and the canvas can show child sessions as branches.
  - A fallback model takes over when quota runs out, compaction no longer hits a dead end, and secrets are masked before they reach a model.
  - Git tools and cards in chat: status, commit, push and pull.
  - Muse gains a settings entry, inbox tools and chat starters. Rules have an Observe state, and the two-week summary shows how many proposals you adopted.
  - Automation triggers can use local computer events, and plugins can add their own.
  - Agents write what they learn about you into the shared portrait, and can move older memories there on request. Agents can have Chinese and English names.
  - Historian leaves titles and icons you set alone.
- **Intelligent UI**: HTML cards can use the bundled three, d3, chart.js and gsap while staying offline. Forms work, and widgets can be saved, edited and keep their records. Cards can no longer navigate themselves or send data out over WebRTC.
- **Voice**: Calls are on by default unless you turned them off, with voice cards and cloud voices.
- **Amadeus**: Sharing covers linked pages, direct invite links and a sharing overview, delivered with Forsion Extend 0.9.6. Also new: local vault switching, a tag tree with `tag:` search and a floating table of contents. Soft line breaks show as line breaks, and whiteboard zoom and file reading positions survive Space switches.
- **Store and plugins**: The Store installs missing prerequisite plugins in one step. Skills can be installed for chosen agents. Uninstalling goes through a 30-day Trash with undo. Plugin views get native styling and a failure card with Retry, and web cards are new.
- **Connections**: Remote MCP servers support OAuth sign-in, and connectors appear in the Store and Settings. Import connections from CC Switch, Claude Code and Codex. Settings has provider presets and the native Anthropic protocol. GPT-6.1 Terra is supported.
- **Quota**: The context ring shows provider quota for direct models, and you can set quota and reset reminders.
- **Interface**:
  - A zoom indicator appears at the bottom right. Split panes share one back, forward and left sidebar control in the leftmost pane. Ribbon overflow is now a +N droplet flyout.
  - Narrow Chat Views keep their controls stable, Floating Panels (Settings, Store) are independent windows, and walkthrough rounds 6 to 8 are included.
  - The phone Dock gains a droplet selection, finger-tracking swipes and a sink-away exit.
- **Events center**: Check-ins, tasks, mini games and announcements in one panel, delivered with Forsion Extend 0.9.6.
- **Reliability**: An unreadable config file is no longer treated as empty, note saves reach disk before the rename, cloud sync keeps concurrent edits, and the tab bar stays clickable on Windows after collapsing the bottom panel.
- **Engine 2.13.14**, with Forsion Extend 0.9.5.

## 2.13.8-beta.2 (2026-10-25)

Preview release: only offered to people who chose the preview channel; stable users won't get it.

- **Agent runs**:
  - Interactive chats no longer stop at turn 90, so long tasks can run through to delivery. A run ends when the model wraps up, the cost limit is reached or you stop it.
  - Codex subscription models can use the Fast tier for quicker answers (billed at that tier).
  - While a child session runs, a status pill sits above the composer; the tray lists sessions that are running or waiting for you.
  - When an admin disables the background model, Forsion switches back to one that works instead of failing.
- **Summary panel**: Progress, Background, Outputs, Sources, Scope, plugin cards and Agent Desk are now collapsible cards, and each card remembers whether it's collapsed. Running background processes get a card of their own.
- **Browser**: pick an element on a web page and send it straight to the chat.
- **Side question**: add images and files (＋, paste or drop); the panel header lists the threads saved on that answer.
- **Upload progress**: uploads in the composer, Files panel, note body, database cells, covers and the file tree show progress in place, with cancel and retry.
- **Canvas**: the selection bar works inside chat canvas cards, and side questions sit at the bottom of the card. On the note canvas and whiteboard, right-drag on blank space pans; zooming is animated.
- **Interface**:
  - The steer queue now has a solid background; the to-do toggle and enter animations are consistent everywhere, and plugin content picks them up automatically.
  - When you reorder by dragging, the dropped row glides from where you let go into its new slot.
  - Ribbon right-click menus match the app's other menus: icons, and no "(Spaces)" style qualifiers.
  - Empty pages such as Muse and the inbox share one empty state that suggests a next step. Agent run settings use one dropdown style, and approval levels use the composer's names (Ask for approval / Approve for me / Full access).
  - Settings: shortcut and Space appearance rows line up; the voice page uses settings cards.
- **Plugins**: the plugin sandbox window reliably comes to the front; engine plugins can add messaging channels (such as WeCom).
- **Voice**: on-device SenseVoice speech recognition follows the language you picked.
- **Engine 2.13.11**, bundled Forsion Extend 0.9.4.

## 2.13.8-beta.1 (2026-10-25)

Preview release: only offered to people who chose the preview channel; stable users won't get it.

- **Plugin sandbox**: try a plugin in an isolated Forsion before installing it. It can't touch your vault, account or installed plugins; afterwards install it or throw it away.
- **Chat**:
  - Reply to a quote in place; quoted text becomes a small tile that jumps back to its source.
  - A count shows new messages below the fold; long pastes collapse into a tile; answer an agent's question from the keyboard; failed sends stay in place so you can retry.
  - More than 3 images in one message stack into a deck you can page through.
  - Hover a link for a preview card, with richer cards for GitHub pull requests and issues.
  - Streaming answers fade in at the tail, and the process line, switches and the selection bar move more smoothly.
  - Canvas mode adds a reading pane, and dragging with the right mouse button on empty space pans the canvas.
  - In narrow windows and on phones, the agent picker opens as a popover or bottom sheet, and as a native list on Android.
  - The agent switch flyout shows avatars.
- **Quick find**: searches conversation text with a preview pane; ⌘↵ jumps straight to the match.
- **Approvals and inbox**:
  - An agent's question no longer blocks the running task; it waits among your pending items.
  - Pending cards follow the latest content, with task cards and a one-line to-do list at the end.
  - Approval previews for account changes and web publishing follow the interface language.
  - An approval letter you deleted or read comes back when the agent asks again.
  - Broadcasts have English versions, shown when the interface is in English.
- **Web publishing**: Tangu can publish a web page or a static folder to Forsion Connect; manage published pages under Forsion Cloud → My web pages.
- **Agent memory**: view and edit an agent's memory on the web and on phones; desktop sync merges memory line by line, so edits on two devices no longer drop lines.
- **Penzor Cloud**: the first sign-in sync card has four categories; the sync page turns each category on or off and syncs it to all devices, this computer only, or one other device; new ruyi-cloud icon.
- **Store submissions**: skills can keep their version in `metadata.version`; the submission page is a split view where you check before submitting, request updates for GitHub and npm items, and edit store details without a new package.
- **Notes**: on the web and on phones, Copy copies the image itself, and the block menu has Copy image; the ⌘[ / ⌘] indent shortcuts are gone; a Tab-indented paragraph turned into a list keeps the gap before its text.
- **Interface**: drop indicators fade between drop points; tooltips and overlays animate in and out. The workspace list says how many rows filters are hiding.
- **Computer Use**: one-click repair when permissions stop working.
- **Windows**: the Mini window docks again after you resize it and its scrollbar stays reachable; the image viewer clears the caption buttons; tabs in a narrow right sidebar are no longer pushed under the caption buttons.
- **Calendar**: fixed adding or subtracting time on daylight-saving days; the bundled calendar plugin is 0.1.1, which fixes saving events on phones.
- **Bundled Forsion Extend 0.9.4**, engine 2.13.9.

## 2.13.7 (2026-10-22)

- **Tangu canvas and chat branches**:
  - Switch to Canvas at the top of the chat column. Each turn becomes a question card and an answer card, stacked vertically by default or laid out side by side. Long answers show a preview on the card: double-click a card to open a reading pane on the right, and use ↑ ↓ to move to the previous or next turn of that branch. Hover the ⊕ under an answer to branch off from there and keep asking, or the ⊕ beside a question to ask it another way. Cards and empty space have right-click menus: branch, copy, By the way, show only this branch, collapse the cards below (they fold into "+N"), and rename or archive a branch. The canvas follows a new answer while it's written, and if you scroll away, an arrow takes you back.
  - Answers have a new Continue from here action that starts a branch from that message; everything before the fork stays the same as in the original chat. Branches sit under the main thread in the left panel, and Tangu knows how many branches the chat has and where each one got to. From the last answer in a branch, Bring back returns you to the original thread with that answer attached to the input as a quote.
  - By the way opens on the right of the chat and keeps what you asked there; Ask in sidebar on selected text is now part of By the way. Under each answer you see the branches, side questions and child sessions that started from it.
- **Child sessions and task cards**: Tangu can open several visible child sessions to split up the work (up to 4 at a time). Each one hands its result back to the main chat when it's done, and the main chat carries on. In the left panel, child sessions sit under their parent with a status at the end of the row: running, waiting for you, or done but not yet viewed. The answer that started them lists them underneath, and a row that's waiting for you offers Reply or Let Tangu answer. When an answer ends with a question, the chat is marked as waiting for you. Task cards have a new Start child session action.
- **Muse's chat and the inbox each have a job**: anything Muse needs you to answer or decide, the to-dos it notes down and background actions that need your approval all come to your chat with Muse; finished work still goes to the inbox. The badge on the Tangu icon counts chats with new messages or waiting for you, and turns a stronger color when one is waiting. A chat that starts waiting for you also sends a system notification. In Settings → Notifications, letters now come as a Daily digest: one a day, or none.
- **Cards in chat do their own math**: for answers such as a mortgage calculator, splitting a bill, unit conversion, vocabulary flashcards or step-by-step guides, change a number in the card and the result updates on the spot, without asking the model again. Cards can show large figures and tables, and a follow-up question carries the values you changed in the card. Web cards in chat are now called Intelligent UI everywhere. Phones still show the previous cards for now.
- **Chat**:
  - Thinking and tool calls are combined into one Process line above the answer. Collapsed, it's a one-line summary (such as "Thought for 8s · Ran 2 commands · Read 1 item"); expanded, it lists every step.
  - Attachments show as tiles: images as square thumbnails, other files as a strip with their type and size. Sent attachments sit above the message, and a message with only attachments no longer draws an empty bubble. Very long prompts fold automatically; click Show all to read the rest (copying, editing and what the model receives still use the full text).
  - Click an image in a chat to view it large right there: switch left and right, zoom with the scroll wheel or a pinch, double-click for actual size, copy or download it, and press Esc to close.
  - Sent messages rise out of the input box; with Reduce motion turned on in your system, they just fade in.
  - No need to drag an image in again to edit it: when this turn has no image, image editing uses the one from the previous message, and it can keep working on the image it just generated. Images dragged into a chat become image attachments (local chats still get the file path too). Editing and generating images in chats that already contain images uses less quota.
  - Thinking levels now work with DeepSeek V4.1 Flash, Gemini 4 and StepFun. When a model doesn't support the level you picked, it uses the nearest one (lower first, then higher), and the level actually used is shown next to Thinking effort.
  - Offline devices in the Tangu workspace collapse into an Offline devices group with a count. Expand it to view them; devices return to the list when they reconnect. The remote device you are viewing stays visible.
- **Penzor Cloud and My drive**:
  - A new Penzor Cloud Space appears on the Ribbon, with Forsion Extend 0.9.3 included. My drive is the single entry point, grouped by source: My uploads, Amadeus vaults, vault sync, Agents, My profile, apps, plugin data and exports. Synced vaults, Agents and profile files can be viewed and downloaded but are read-only here. Ordinary app files can be managed according to their source permissions, and plugin data is shown as a summary. Synced files also show which device wrote them.
  - In My uploads, upload files or whole folders, create folders, or drag files in from Finder. Download, rename, move, move to trash, and view or restore previous versions. Each file can be up to 50 MB. Uploads and downloads queue in the background even when you switch Spaces; a floating card at the bottom right shows progress, pause, cancel and retry. The Ribbon icon has a progress ring, and quitting with transfers running asks first. Exports can be downloaded, renamed and deleted.
  - Unified usage shows the limit for your account's entitlements, counts current files and trash, and lists history separately without counting it toward the unified quota for now. Unified accounting and notices become available after the cloud service update: a notice comes first, followed by at least 30 days of grace after acknowledgment. Your account notice states whether new writes are restricted. Existing files remain accessible before the server update, and unknown usage is never shown as zero. Storage quota errors no longer appear as a single-file size limit.
  - Sync sets two-way rules per folder: use the cloud default folder, a device folder, or no sync. A child folder can override its parent. Choose the human profile scope independently; the default calendar uses human/CALENDAR.db, while plugin data keeps its own sync management. Transfers and history have separate tabs, with pause, resume and retry. Existing accounts and sync settings are preserved, and a transfer preview appears before new rules are first applied.
  - Before the first sync, inspect the files on both sides and the proposed uploads and downloads, then confirm. Changing a rule does not silently overwrite the other side. When a quota limit prevents syncing, smaller files can go first; files that do not fit stay on this computer and are not deleted.
  - Web and Mobile include Extend account, Store, announcement and Penzor Cloud entry points. Browse an existing account's drive and upload or download files; automatic syncing of desktop folders still runs on desktop.
- **Guide**: a new Guide Space is Forsion's manual. Chapters unlock level by level, the tasks are things you do anyway, and whatever you've done already counts. Each chapter has a diagram under its intro that shows where to look. Take me there switches to the right place and rings the spot to click on the actual screen; you click it yourself, and the ring moves on to the next step. Ask Tangu in the right panel is Tangu's own chat, with the current chapter attached above the input as a quote. Each new level brings an inbox letter with things to try next.
- **Me**: the Agents list has a new Me row at the top. It opens the profile all your agents share about you, in three sections: Collaboration, Portrait and Memory. Collaboration shows what you ask of every agent on top and what you and your agents have agreed on below. You can edit each one directly, with a change history and undo. Collaboration update cards in a chat take you there with View handbook or Revise, and an agent's Collaboration tab links to it as well. With the Agents & memory master switch on, the human profile folder syncs across your computers, and if two computers change it, the edits are merged line by line first. Schedules your agents set up sync too, and each automatic task still runs only on the computer that scheduled it.
- **Home**:
  - New theme backgrounds: Orbit, Sun path, Paper and Glyphs, and Forsion rings is back. Orbit and Sun path drift slowly; turn the motion off in the wallpaper panel or in Settings → Appearance → Home wallpaper motion. Glyphs fills the screen with faint characters that ripple out from the cursor as you type, and also when you click an empty spot or send a message.
  - Recent-activity cards now sit below the input box (desktop): 4 by default, 1 to 6 from the right-click menu. The calendar card shows your next event and the inbox card your unread count, and the greeting and date share one line.
  - The achievements panel is split into Cloud achievements and On this device; cloud achievements add up across your account and come with rewards to claim. When an achievement is ready to claim, the trophy on the Ribbon shows a dot (on "⋯" when the trophy is tucked in there).
  - The Hack2Gate poster is gone, and Images only uses the picture you upload.
  - After you open another view from Home, switching away and back, or clicking the Home icon again, returns to Home itself; other tabs stay open in the background.
- **Colors**: theme colors are now layered by role. Buttons and actions use the theme color, cues such as selection, focus and progress use the highlight color, and hover is always a neutral gray. Settings → Appearance → Colors has a new Highlight row: follow the theme color, pick one of six built-in colors, or choose your own. The Coral, Lavender and Clear blue backgrounds were redone as Clay, Dusk and Mist (if you had one selected, you get its new version), and Sage is new. In light mode, primary buttons in Classic and Ink are one step lighter.
- **Interface**:
  - Switching Spaces has a transition: click the Ribbon and the workspace slides up or down in the Ribbon's direction while the Ribbon itself stays put. With Reduce motion on, it just fades. Not on phones yet.
  - One switcher for view modes: Chat / Canvas, Note / Canvas, the calendar's Day / Week / 3 days / Month and similar switches all sit at the far left of the view's top row. ⌥⌘V (Ctrl+Alt+V on Windows) moves to the next mode, and "View mode" is searchable in the command palette. In a narrow view only the icons remain, and narrower still it turns into a dropdown. Code Studio, workspace files and the file preview window use it too.
  - The Agent Desk and Mini cards have floating capsules instead of top bars. With the Agent Desk on the right expanded, two capsules sit on top: the item name on the left, which also switches items, and the view buttons, "⋯" and Clear / Collapse on the right; content scrolls underneath. A Mini card's top bar now matches the phone: the Space and a title dropdown (to switch chats or notes) on the left, New, Show in main window and Close on the right.
- **The right panel follows the main view**: whichever kind of view is in front in the main area, the right panel switches to the set that goes with it: details, files and outline for a chat; chat, outline, backlinks and graph for a note; chat for PDFs, images, whiteboards and the like; to-dos for the calendar. Opening another file of the same kind leaves the right panel alone. Views you put in the right panel yourself and ones the Space pins are never closed, and ones you close don't come back after a restart.
- **Calendar and tasks**:
  - A dedicated Tasks Space shares its task view with Calendar’s right panel. The core plugin `@forsion/calendar` provides both, is installed with the app and checks for updates. The existing Calendar Space and customized layouts stay in place. The default calendar uses `human/CALENDAR.db` and can sync with your profile.
  - The calendar has a new layout: a mini month and your list of calendars on the left (click a color square to show or hide that calendar), to-dos on the right. Events are light blocks with a colored line on the left, and past ones fade. Calendar Spaces whose layout you never changed switch to the new one; customized layouts stay as they are.
  - Click an empty slot and type a title right there to create a one-hour event; press and drag to set its length, or drag across the all-day row for an event spanning several days. Dragged events snap to 15 minutes, ⌥-drag makes a copy, and moving or deleting an event can be undone with ⌘Z. Shortcuts: C for new, T for today, D / W / 3 / M to switch views.
  - Clicking an event opens an edit card beside it. Quick add for tasks moved to the top: type a line and press Enter to keep adding, with an optional date. It understands phrases like "tomorrow 3pm" or "next Monday", and you can create the first list directly. Completing a task offers undo and native mobile touch feedback; tasks can also be dragged into the time grid. Lists, toolbars and calendar display settings use a compact layout.
  - Events have a right-click menu (or press Shift+F10, or use Event actions on the edit card): copy, cut, clone (⌘D), paste, delete and copy summary, with undo and redo for the last 20 steps. Cloning an event that is a note copies the note's text too. Drag the top or bottom edge of a selected event to change its start or end time.
  - On phones, tapping an event opens a drawer at the bottom with its details, precise time editing and delete. Tapping near the edge of a short event used to count as a drag and open nothing; it opens the drawer now. Drag handles appear only once an event is selected, and the start and end times update live while you drag.
  - Opened as its own tab, the to-do view is the full version: filter by Today / Scheduled / All and by list at the top, choose which list a new to-do goes into and press N to add one, drag a to-do onto a group such as Tomorrow to change its date (undoable), move with ↑ / ↓ and check it off with Space. In the calendar's right panel and in Mini cards it's the compact version.
- **Whiteboards**:
  - A row of view buttons at the bottom: Grid (⌘'), Snap to objects (⌥S), View mode (⌥R), Zen mode (⌥Z) and Full screen, plus a pen mode button in front when you use a stylus. Turning on the grid also opens its settings: spacing, major line interval, direction (squares, horizontal lines only or vertical lines only) and strength. Whiteboards zoom to fit everything when they open. View mode's shortcut and right-click menu used to do nothing; they work now. On phones these are in the menu.
  - Drawing with a stylus keeps up better: fast strokes no longer drop points, and pressure lines up point by point. If your palm touches the screen mid-stroke, the stroke is no longer cut short or deleted, and you can start drawing with your palm already resting on the screen.
- **Notes**:
  - The @ mention panel has categories: All, Agents, Dates and Notes; switch with ← / →.
  - forsion:// links in a page open inside the app (in the editor, hold ⌘ / Ctrl while you click).
  - Typing or deleting no longer makes fold arrows twitch or the content below jump. Editing after consecutive Enter presses inside a folded block is also fixed.
  - If you keep typing while a note or folder is being moved, the last input during the handoff is preserved. Your text no longer lands in a conflict copy in the old folder, and an old copy of the note no longer reappears where it used to be.
  - On the Cloud side, synced vault sections show which devices sync them ("This device" for this one) and come before the Cloud vault section. Right-click a top-level folder to show it as a synced vault, or remove a section left behind by older versions.
- **Settings**:
  - Settings → Models is reorganized into three parts. Default models are grouped into chat, image, voice and translation, each showing where its value comes from, with one click to go back to following it; read-aloud, voice call and voice input models moved here too. Model library lists every model in six types, and cloud models can be hidden on this computer. Under Providers, you can set each model's type and Text only flag, or type in a model name.
  - Web search is now an ordered list: connected search sources are tried in the order you set. Drag to reorder and test each one; a key is saved only once its test passes. DeepSeek is a new search source (bring your own key).
  - New Settings → Devices, which opens from the device pill on the Ribbon: switch between this computer, the cloud and other devices, and turn on Allow other devices to connect, all in one place. Paired devices are now called Visiting devices and are folded away by default. Computer Use moved into the AI group next to Browser control, and searching "strict background" finds it.
  - In Settings → Shortcuts, recording a key that another command already uses shows a note under the row, and nothing changes until you click Reassign here; the other command no longer loses its key silently. System-reserved keys such as ⌘Q or copy and paste are blocked, and keys the note editor would take first (⌘B for bold, for example) can be saved with a warning. The Keys toggle in the search box lists the commands that use whatever key you press. Clashes that already exist show as "N conflicts" in the toolbar and can be filtered. Global shortcuts, such as the one for the Mini window, pause while you record so they can't grab the keys.
  - Settings → Forsion Cloud is regrouped: the sidebar now has Account, Membership & usage, Backpack, Submissions, and Help & diagnostics, with tabs under Account, Membership & usage, and Help & diagnostics. Every page can be found in Settings search.
- **Git**: the project's Git tab has a new Remotes card that lists every remote, which account it uses and where pushes go now. Each row offers Push here from now on and Push here once, and the Push button names where it pushes. The three publish buttons are now one Add remote… dialog, which also works when the project already has a remote: new remotes are named after their site, and the existing origin is left alone. Remotes that aren't called origin are recognized too. When the account Forsion brings is turned away (no permission, or repository not found), the push or pull is tried once more with this computer's own Git credentials. In Settings, Accounts shows which account each site uses, Commit identity has its own panel that marks which level is in use, and the old Git panel is now called Commits and pushes.
- **Store and plugins**:
  - A plugin's page in the Store has Overview, Comments and Versions. You can comment and reply, and authors get comments in their inbox. Forsion version and platform are checked before installing. In a chat, you can ask Tangu to search the Store; results come as plugin cards that install with one click.
  - The Submissions page adds a detailed description, tags, Forsion requirements and supported platforms, and plugin names may repeat.
  - A plugin's details page lists the capabilities it asks for (such as "read and write your databases, read and write @ tasks in notes, read the foreground window"). In Settings → Hooks, hooks that come with a plugin are marked "From plugin · observe only".
  - Migration-aware plugins use stable English ID data folders while retaining the original folders and migration records, so changing a display name does not hide existing data. Custom folders stay as they are.
- **Open files from your system**: PDF and Markdown files can be opened with Forsion (Open With in Finder, dropping onto the Dock icon, or double-clicking on Windows). Files outside your notes vault open in a temporary tab for preview; Markdown can be edited there and is saved back to the original file without being imported into the vault. Files inside the vault open as notes as usual.
- **The Chrome extension is now Forsion Clip**:
  - Tangu for Chrome has been merged into the Forsion Clip web clipper, so one extension does both: clip pages into your vault, and let Tangu keep working in the Chrome you use, in its own "Tangu" tab group in the background. The extension ID and folder are unchanged: after updating, click Reload on Chrome's extensions page (or restart Chrome) and your existing pairing is kept.
  - Installing: in Settings → Browser control, click Open extensions in Chrome and turn on Developer mode, then drag the Forsion Clip card from Settings onto the extensions page. You can also copy the path or open the extension folder and load it by hand.
  - Pairing: once installed, Clip asks to connect and Forsion shows a prompt. Click Allow and turn on to set up clipping and browser control in one go (this also turns on Allow other devices to connect); if you'd rather not, you can still paste the connection code by hand. The Settings card shows whether Clip is installed and connected, and which version. When a Forsion update brings a newer Clip, a connected Clip switches to it on its own (keep Developer mode on in Chrome).
- **Faster**: long chats open much faster and no longer stutter while an answer streams in. Opening or closing the sidebar on a long note takes a fraction of a second instead of over a second, and typing is smoother. Code blocks are highlighted only when they scroll into view.
- **Terms updates**: when the Terms of Service or Privacy Policy change, a card after you sign in explains what changed. Usually you just click Got it; when you need to agree again, you choose Accept or Decline and sign out. Once you've confirmed on one device, the others don't ask again. Windows that pop up on their own (terms, cloud sync, What's new, plugin announcements) now appear one at a time, and wait while onboarding is open.
- **Updates**:
  - When a new version is available, a two-column What's new window opens: versions on the left (earlier versions included) and that version's post from the website's release notes on the right. If the website can't be reached, the changelog is shown instead. Open it anytime from Settings → About. While the app is open, Forsion also checks for updates every 6 hours and after the computer wakes from sleep.
  - A new version is offered only once it is on the website's download page. In mainland China the installer downloads from the website by default, elsewhere from GitHub, and it switches to the other one if a download stalls; you can also switch while downloading, or pin one in Settings → About → Download from. On macOS, Download installer starts this version's .dmg download in your browser instead of opening the Releases page.
  - Desktop and engine versions are independent: Desktop 2.13.7 includes engine 2.13.8, and hot updates check compatibility against the actual desktop version.
- **Android**:
  - Quitting while you're in Tangu no longer loses your open tabs on the next launch, and when Start in is set to another Space, that Space no longer opens with the previous Space's tabs and panels.
  - On tablets and on phones in landscape, Spaces move to a full-height bar on the left: Home comes first, pinned Spaces take priority when they don't all fit and the last slot is All, and your avatar sits at the bottom; in portrait the bottom Dock stays. The title capsule moves into the main area, and Home is centered on tablets. Whiteboards fill the whole screen height with their menu and toolbar in the capsule row, and with a finger the pan hint now says to drag or pinch with two fingers.
  - In the image viewer, pinch to zoom, swipe left or right to switch images and drag down to close; system back closes it too. Downloaded images are saved to Downloads.
  - The "⋯" in the top bar shows a dot when there's an achievement to claim, and the dot on Tangu also counts new messages and waiting chats with Muse.
  - The view mode switcher sits between the two top-bar capsules (with the native top bar, it's under View mode in "⋯"), and the notes bottom bar no longer has a canvas button.
  - Standalone whiteboards and databases in subfolders no longer show "File missing" when opened.
  - Installing a plugin from the Store that doesn't support phones, or needs a newer app version, now tells you why instead of showing an English error code.
- **Windows**:
  - Quickly dragging a Mini card's edge or corner to resize it no longer sometimes does nothing.
  - Mini cards now animate when they fold against the screen edge and when they expand, no longer show square corners after a theme change, and stay on their own monitor when folded against an edge shared with another monitor.
  - Note paths are now written one way and case-equivalent paths reuse a tab, so the same note is no longer treated as two: tab following, unsaved drafts, pins and calendar settings all line up, and records from older versions convert automatically.
  - Approvals: in Ask mode, bounded read-only cmd directory queries and text searches can be combined without repeated approval. Writes, credential reads and other programs still require approval (`git status` too). Muse reads its own logs and files with a file-reading tool that needs no approval, instead of queuing a string of approval cards.
  - Window buttons no longer overlap the tab bar, and installation and removal preserve other apps’ file associations.
- **Web** (takes effect once the web version is updated):
  - Opened in a phone or tablet browser, the web version now looks and works like the Android app: a bottom Dock in portrait and a bar on the left on tablets in landscape. An iPad opened or refreshed in landscape gets this layout too, instead of the desktop one.
  - Your Forsion account page, the Store (membership, points, items and plugin submissions), announcements and Penzor Cloud are now on the web, and Penzor Cloud can browse, upload and download files.
- **Plugins** (for authors): the forsion-plugin skill is now 1.60.1.
  - Views and UI: a plugin view can close itself from its own content with `view.close()` (the same API for desktop floating panels and Web overlays); `ctx.ui.mountSettingsPage` / `mountSettingsItem` draw settings pages like the host's from data, laid out by control on phones; `ctx.ui.setViewModes` puts a view mode switcher in a plugin view's top row; `ctx.registerToolResultRenderer` gives your engine half's tools native result cards that can move between the chat and the Agent Desk; `ctx.ui.contextMenu` adds `opts.keepOpen` and a handle with `update(items)`, so checklists can be ticked several times in a row, and long menus scroll (up to 200 items); `ctx.ui.mountModelPicker` and per-call model choice are new too; a setting with `secret: true` shows as a password field (masked, not encrypted).
  - Layout and Ribbon: `rightCompanions` on `registerView` declares the right panel set a view wants when it's in front; `mainCompanions` and `setCompanionsVisible` support companion views in the main area; `ctx.app.setSpaceDot` / `setSpaceProgress` put a dot or a progress ring on your Space in the Ribbon; `ctx.spaces.mountIcon` follows the Space, so re-registering the same id with a new icon redraws it in place; `ctx.closeView(id, { collapse: true })` collapses a whole side; `ctx.app.queuePopup` puts your own pop-ups in the host's queue; an item in a Space recipe's `layout.main` can set `"mainPage": true` to be the page you land on in that Space.
  - Data and events: `ctx.databases` / `ctx.noteTasks` read and write databases and @ tasks in notes; the `calendar` tier of `ctx.calendar` (overlay calendar sources, calendar settings, .ics management), `ctx.ui.mountRecord`, `openNote` jumping to a heading, and notifications with action buttons; `ctx.app.onVaultEvent` reports creates, deletes, renames and outside changes in the vault; a command receipt can carry a `result` for the model; `"syncData": true` in the manifest syncs plugin data with the account across desktop and phone; plus `ctx.spaces`, `ctx.tangu.mountComposer`, `ctx.app.openSpace` / `openLink` / `watchAccountName`, `ctx.wallpaper.bing` and `ctx.achievements`.
  - Engine plugins: the manifest can declare a bundled stdio MCP server (`mcpServers`) and observe-only `hooks` that never block, started and stopped with the plugin; the tool context exposes `presentDesk` / `runId`; a plugin's details page lists the capabilities its manifest declares.
  - Work folders and the personal calendar: new plugin IDs use stable English identifiers. Use the schema-aware `workFolder` / `migrateWorkFolder` migration once, preserving original data and per-vault records. Local plugins with both `databases` and `calendar` capabilities can access the personal calendar through the host-provided `human://CALENDAR.db` reference; never treat it as a filesystem path.
- **Fixes**:
  - DeepSeek V4.1 Flash couldn't see images you sent (they were turned into a text description first).
  - In long chats and long notes, jumping from the outline or a search result got pulled back to the bottom or landed in the wrong place.
  - Editing an image without an attachment made the agent retry the same error over and over; it now says that a path isn't an attachment and asks you to attach the image again.
  - The pointer over an inbox letter's body was always a grab hand, and inbox list subtitles showed backslashes, as in `run\_bash`.
  - On macOS, shortcuts with ⌥ failed because ⌥ changed the character typed; they now go by key position, and modifier keys in shortcut hints follow the system menu order (⌥⇧⌘).
  - View on trace notes, evolution update cards and notifications only opened the top of Tangu's details; it now scrolls to the matching entry and highlights it briefly.
  - With the calendar open in a tab, switching to another tab and back made the week view jump to August and the month view to a different month.
  - In the English interface, calendar event cards and the new-event card showed dates in Chinese.
  - English chats were sometimes given Chinese titles and summaries.
  - In notes, pressing ← or Backspace at the start of a line inside a fold block, or pressing Enter twice, no longer splits content out of the block; collapsing it hides the complete content.

## 2.13.4 (2026-10-14)

- **Reference apps and windows**: press ⌘ twice in any app to send the current window into a chat or note as a reference, with a screenshot of that window attached (this needs Screen Recording permission; without it only the reference is sent). It works while another app is in front, and the reference goes to the cursor, then a visible input card, then a new chat. Change the shortcut to double ⇧, double ⌥ or a regular key combination in Settings → Shortcuts.
- **One selection menu**: selecting text in notes, PDFs and chats brings up the same menu, with the current view's own tools first; you can change the order in Settings. Translations show as a card and use machine translation by default.
- **Translation model**: Settings → Models has a new Translation row under the default models for a dedicated translation model (Forsion Cloud provides machine translation models). Leave it empty to use the current chat model.
- **Peek at a Space**: rest the pointer on a Space icon in the left bar to bring up that Space's left panel and use it directly. Items you open there open in a new tab next to the current one, without switching Space. Items that open a view can be dragged to the tab bar or the main area.
- **New chat**:
  - The bar above the input card: the project pill is aligned, the opening note joins this bar, and you can add extra folders to the chat.
  - The run location pill: choose whether the chat runs on this computer or on another computer in Devices; offline devices are folded away by default.
  - A new chat opened from Notes lands in the notes vault when no project is chosen. A new chat's model no longer gets stuck on the default helper model.
- **Talk to Muse directly**: you can chat with Muse in its own chat, and it notes down what you ask of it first. When the Agent Desk on the right is idle, it shows a small Muse Space card.
- **Cards in chat**: whether a card appears depends on what the answer contains, and the card is the answer. The setting for how many cards appear moved to Settings → Models.
- **Prompt suggestions** are on by default and stay until the next turn starts. The switch is in Settings → Advanced → UI & sessions.
- **An agent's Growth page** is split into Memory, Log and Evolution, with the log folded by day.
- **Git**: push and pull with your linked GitHub account; Settings has a new Accounts page and a commit identity; connect an existing remote, publish a project to GitHub, or clone a project from a Git URL.
- **Notes**:
  - File wikilinks open in a split beside the current note; right-click a file link for the file menu; embedded files show their source when the cursor enters them, as in Obsidian; wikilinks have a new look; images and videos open inside the app.
  - Selecting across lines by dragging is more accurate; switching tabs keeps the scroll position; ⌘-click opens a new tab; clicking in the gap between blocks puts the cursor in the nearest block.
- **Projects**: both `AGENTS.md` and `CLAUDE.md` in the same folder are read; chats in the notes vault show project details too.
- **Inbox**: message rows have two lines and the reading pane shows the sender on top; messages can be grouped and folded by sender; action buttons appear at the end of a row on hover.
- **Plugin files** are written to `Plugins/<plugin name>` in the notes vault by default.
- **Cloud read-aloud**: when none of your own providers has a read-aloud model, read-aloud goes through Forsion Cloud.
- **First-run guide**: Computer History is now part of it (off by default; you read and confirm what it records before turning it on). The flow, layout and motion were reworked, and you can click back to any step you have visited. After an update you only see the steps that are new in this version.
- **Android**:
  - Home no longer shows the previous Space's list. System back: the first level goes to Home, and back on Home once more leaves the app; pages opened from a list go back to the list; an edge back swipe moves the page with your finger (Android 14 and later).
  - Input bars and toolbars at the bottom rise and fall with the keyboard; Home cards can be edited with a long press; multi-select sheets tick in place; swiping a row and letting go spring back naturally; presses show a ripple.
  - The inbox uses the phone layout; notification cards sit below the top capsules; the item in "⋯" is called Command palette again.
- **Windows**: attachment links follow a note when you move it, so images no longer break; Mini cards fold against the screen edge when dragged there; project details show instruction files as paths inside the project; fixed escaping in a few Git settings.
- **Computer Use updated to 0.7.1**: double ⌘, double ⇧ and double ⌥ gestures (used by app references) and capturing a single window.
- **Plugins** (for authors): the text selection menu has a plugin interface; `ctx.tangu.translate` is new; a bundle with an engine plugin reaches its engine plugin even when its install folder name differs from the manifest `id` (2.13.3 and earlier required them to match); plugin files go to `Plugins/<plugin name>` by default.
- **Fix**: in a product made of plugins only, the Space you were last in turned blank after a reload.

## 2.13.3 (2026-10-12)

- **Profile**: Settings → Forsion Cloud has a new Profile page. It is the same profile as in the web account center. Change your photo, nickname, bio and links in place, feature your works, change the cover and avatar frame, and make the profile public at a web address if you like. Your email, phone number, membership expiry, points and quota never appear on it.
- **Cards in chat show up on their own**: answers such as an itinerary, a checklist, a pick-one choice or a list of steps now come as cards even when you did not ask for one, and actions inside a card have transitions. When a card's content occasionally lands in the reply as raw text, it is corrected automatically.
- **Quotes and Ask in sidebar**: a message can carry several quotes, and they stay as cards after you send it. Ask in sidebar on selected text now opens a side chat in the right sidebar instead of interrupting the current chat.
- **Mini cards can be resized**: drag an edge or a corner, from 260×160 up to 640×900. A card reopens at the size you last used.
- **PDF**: with a plugin that takes over PDFs installed (Better PDF, for example), PDF links in notes, links with a page number and quotes in chat all open in the plugin, following Default open with.
- **Notes**: the hover preview card closes after you follow a wikilink to another page. `[[` references in the chat input fall back to fuzzy matching when no name matches exactly.
- **Interface**: all dashed borders are gone. Dragging a file into the chat area tints the whole area and lights up the input box; the Files panel, Image Studio and placeholder buttons follow the same treatment.
- **Android**:
  - Opening a chat, going back, swiping back and switching Spaces are smoother; long chats render in batches.
  - Home is a single page: it has no tabs and always opens on Home itself; chats and notes you open from Home go to their own Space.
- **Computer Use updated to 0.6.3**:
  - Apps that can only be driven from the screenshot, such as WeChat: results now state that coordinates are pixels in the screenshot; scrolling and dragging by coordinates use real input, and scroll distance uses the same unit as coordinates; with Mos installed, scroll direction and distance are no longer altered.
  - When a window is on another desktop, the error explains why and how to bring it back.
  - Strict background, Show what the agent is doing, Managed browser and Browser tools in the plugin settings used to have no effect when changed; they now apply.
- **Plugins** (for authors): `ctx.ui.mountMarkdownEditor` has a new `modes: false` option that hides the Edit / Source / Preview row; a file type that takes over `.pdf` receives opens with a page number or quote through `file.onGoto`; Mini panel layouts should follow their container instead of assuming 320×420.
- **Fix**: after a truncated emoji appeared in a chat, every later message in that chat failed to send.

## 2.13.2 (2026-10-11)

- **The new tab page is organized by what you want to do**: search, recently used, new, open (one tile per Space) and the sidebar panels of the current Space. Clicking another Space's tile opens its view in the current tab; the browser and the terminal open in place too.
- **Visuals in chat**: charts and small tool cards in a reply render while they are being generated, and buttons inside a card can go back and change the answer. The agent can also return native document cards, calendar and to-do cards, and app cards. Choose how many cards you get in Settings.
- **Voice calls can go through Forsion cloud**: once you sign in to your Forsion account, you can make voice calls without configuring a call model yourself; calls are charged by duration against your membership quota. The mobile app can make calls too, with the call shown as a bar at the top of the page while chat keeps working. Requires a call model enabled on the server.
- **Prompt suggestions** (off by default): after a turn ends, the empty input box shows a likely next message in gray; press Tab to accept it. Turn it on in Settings → Appearance. Desktop only.
- **The agent can tell how much is left**: ask it how much room this conversation has left, or about your Forsion account's quota, membership and points. Anything that acts on your account asks for your confirmation every time.
- **The agent tells you what it noted, right away**: when the agent writes a memory or an evolution record, a receipt line appears under the reply; changes to the collaboration notes come as a separate request card. What the background review writes is attached after the reply it belongs to, and items left for you to confirm can be accepted or discarded in place. A new chat mentions above the input box what was noted in the background since last time.
- **Collaboration notes are now written for you to read**: each item is something you do, in words you have used. Notes written by an older version show “Have the agent rewrite it” next to them; your corrections go to memory and no longer change the notes.
- **Project details have a new Pull action.** Once Forsion Git is enabled on the server, you can also publish a project to it in one step; the app fetches the push and pull credentials for you.
- **Support for the Claude 5.5 generation**: Haiku 5.5 is recognized; Sonnet 5.5 cannot turn thinking off, so choosing Off falls back to the lowest level.
- **Screenshots and images**:
  - Computer Use no longer resends every old screenshot each turn and keeps only the latest 3; large images are downscaled before they enter the conversation. Long tasks run faster and are interrupted less often.
  - When the main model has no image input, the interface says so while a screenshot is being transcribed; Computer Use is unavailable in that case and explains why.
- **macOS**: detached windows and Space windows no longer have the empty title strip above the tab bar. The installer window's background shows what to do if the app will not open. An app icon you chose stays after you quit.
- **Windows**: the default splash no longer flashes by. An app icon you chose stays on the shortcut after you quit.
- **Android**:
  - The top bar and the Dock are now floating glass capsules. The Dock has five slots with the icon above the name; full-screen lists and the home page use a one-handed layout: one main button plus gestures, and swipe actions show icons only.
  - Chat page: the page no longer jumps when the keyboard opens; the send button moved to the right of the input box and modes moved into the model menu; wide tables scroll sideways inside their own frame.
  - Spaces bundled with a plugin now appear; a plugin's own files read and write correctly in a cloud vault; plugins that only support desktop are marked Desktop only in the Store.
  - The home screen icon follows the icon chosen in the app.
- **Plugins**:
  - When an installed plugin's Space does not appear, the plugin card and the Sandbox panel say why.
  - Open settings on an installed plugin in the Store goes straight to that plugin's own settings page.
  - For authors: `ctx.ui.mountBoard` / `boardToSvg` add a whiteboard handwriting layer over a plugin's own content; list sources support hierarchy, dragging and renaming.
- **Notes**:
  - After you move a note or a folder elsewhere, or move blocks across folders, the image and attachment references inside are recalculated and no longer break.
  - The trash of a cloud vault now lists deleted files and can restore them.
  - Saving in a cloud vault no longer corrupts image addresses; notes already saved that way display correctly when opened.
  - Database column widths fit their content more accurately; the first click into a long note no longer stutters.
- **Fixes**:
  - An unsent draft in the input box is kept per conversation and no longer carries over when you switch conversations or start a new chat.
  - In the Inbox, a reply that arrived after an approval only lit the red dot and did not appear in the list.
  - With Settings open on another page, jumping to the same location again from elsewhere did nothing.
  - In dark mode, the input card of the sidebar chat did not read as a card.
  - With interface zoom other than 100%, the whiteboard layer did not line up with the content under it.
  - Icon buttons on the Inbox reading page and the Button block in notes never had their styles applied.
  - On the web and mobile, sending a message more than 30 minutes after a conversation started failed. Takes effect after the server is updated.
  - When a web fetch only gets a page title, the agent says so and switches to the browser.
  - Feedback attachments include the whole conversation instead of only the latest 500 messages.
- The default Ribbon order is now Tangu → Notes → Calendar → Inbox → Agents → Coding → Images.
- Smaller local conversation database: intermediate streaming data of finished conversations is kept for 7 days only.

## 2.13.1 (2026-10-06)

- **The Market is now the Store.** Agents and Spaces are listed under Plugins. A new Membership & points section in the sidebar works once you sign in to your Forsion account: it shows your current plan and points balance, and lets you pick a plan and pay, buy point packs and redeem items with points.
- **Dock a chat beside an app (macOS).** Run “Dock a chat beside an app” from the command palette and pick a window on screen. The chat panel docks beside it and follows when you drag, move or resize that window. Messages in the panel reference the app by default, so the agent can look at it and control it directly.
- **Computer History now works on Windows.** Once you turn it on in Settings, it records app switches, window titles, browser URLs and typed text. Password fields, password managers and private windows are never recorded.
- **Windows**: dragging a Space icon off the Ribbon no longer opens a window when you press Esc or release it elsewhere. On machines without hardware acceleration or with slow rendering, the “Tree shadow” splash shows a static scene instead of stuttering.
- The current Space is no longer highlighted in the Ribbon's recently used group. Only its icon on the bar marks where you are.
- Fixed: the web version always failed its connection check, which left the input box disabled.
- The built-in Computer Use is updated to 0.6.2.

## 2.13.0 (2026-10-06)

- **A native shell on Android.** The top bar, bottom navigation bar and half-screen sheets now use native system controls: opening a Space shows its list first, tapping an item opens the main area, and Back returns to the list. The avatar menu switches between local and cloud, switches Units and opens Settings. You can also install and run external plugins on your phone. Other phone improvements: badges and haptic feedback on the bottom bar, a long-press menu on messages, voice input, Share to Forsion from other apps, the + button split into Camera, Photos and Files, dropdowns shown as half-screen sheets, times on session rows and a clearer offline message. System notifications tell you when a background task finishes or needs your approval, and command confirmations can be denied or allowed right on the notification.
- **Open a whole Space in its own window.** Right-click it on the Ribbon, ⌘/Ctrl-click it, or drag its icon off the Ribbon. Each Space gets one window, and its position and size are kept across restarts. The middle of the Ribbon now lists recently used Spaces; set how many in Settings → Appearance, or turn the list off.
- **A new default splash screen, Tree shadow.** Window light and branch shadows on a wall with a line of Fusang poetry, in daylight for light mode and moonlight for dark mode, with the version number in the lower left. The earlier tree-mark animation is still there as Splash media → Classic icon. You can also use your own splash media and app icon in Settings → Appearance → Splash & icon. On Windows, starting in dark mode no longer flashes a light background first.
- **Each Space can have its own appearance.** In Settings → Space → Space appearance, set the design language, accent color, background color and light or dark mode for each Space. Tinting the shell from content is now off by default and can be turned on in Settings.
- **Interface**: the layers of the dark theme have been retuned, and there is a new Ink color scheme. Primary buttons in dark mode are no longer a block of white. Two new appearance switches, Relaxed text and Gentle transitions, are on by default, and Dim surroundings is off by default. The Ribbon returns to its place after you scroll it, which you can turn off; its command area now keeps five items in view instead of four, and expanding or collapsing it is animated. The slash menu no longer shifts when you switch categories, and the model menu's submenu is no longer taken over by rows you pass on the way.
- **Hand work to agents from a note**: three new blocks — Page instructions, Agent task and Reusable prompt. Type `@Agent` to insert a task to hand off; it runs in the background while the note stays open. AI commands in the slash menu are grouped into Writing, Instructions, Tasks and Prompts.
- **PDF**: the built-in PDF reader is now read-only and reloads in place when the file changes. Plugins can take over .pdf files, and Settings lets you choose the default opener. Built-in PDF annotation is removed in this version and will come back as a plugin.
- **Image Studio** now uses a project-and-detail layout: project navigation on the left, a launchpad or the canvas in the main area, and the conversation on the right beside the properties.
- **Links**: web links in the app open in your system browser by default, and web citations in chat follow the same setting. You can switch back to the built-in browser in Settings.
- **Voice**: Qwen-Audio-Realtime is available for calls. You can choose the cloning model for read-aloud voices, and the app guides you through recording a sample and checks it locally. Fixed voice sample uploads timing out from outside mainland China.
- **Memory and self-improvement**:
  - Memory is split into project and global scopes. When a project's memory is full, the model tidies it before saving, and sentences that were merged or dropped can be restored one by one in the project details.
  - Working notes are now called the Evolution Record. Agents can write to it themselves, and you accept or discard risky entries one at a time. Agents put away tools and skills they rarely use, and Muse reviews usage weekly.
  - Background reviews start as soon as something goes wrong: you correct the agent, you stop it, tools fail repeatedly, or it says it finished when it did not.
  - Automatic recall in a project session no longer brings in what was said in other projects. Sessions for team members, discussions and sub-agents follow the project they belong to.
- **Agents can read and change some settings on this device.** Every change takes effect only after you confirm it. Credentials, approval levels and permission settings are not available to agents.
- **Plan mode is no longer available in team mode.** Its menu item is dimmed and says why.
- **More reliable subscription sign-in**: tokens renew automatically when they are used, including for image generation, image editing and read aloud.
- **Cloud sync**: agent-level collaboration notes (HUMAN.md) are now synced, and log sync no longer loses the cloud header. Syncing across devices takes effect once the server is updated.
- **Windows**: running commands no longer opens a console window, and no child processes are left behind after a timeout, a cancel or a stop.
- **Plugins (for authors)**:
  - `ctx.tangu.mountChat` mounts the native conversation in a plugin's own view, and `ctx.app.trash` moves files in the vault to the trash.
  - A Space can declare pinned Views (`pinned`) and use its own icon file (`iconFile`).
  - Plugins can take over a file type with `override: true`. Only .pdf is open for now.
  - Mount APIs return a `{ render, dispose }` handle. Extend View has a new close reason, `layout`, so layout changes are no longer reported as the user closing the view.
  - During voice calls the host provides the audio level through `agentStatus.speechLevel`, which plugins can use for lip sync.
  - Local plugin task APIs: `ctx.tangu.request` calls routes of an engine plugin in the same bundle, `ctx.tangu.openSession` opens a task session, `ctx.registerScopedRoutes` registers ownership-checked routes, `ctx.paths.dataDir` gives a stable data directory, and the `runs` APIs create and track background tasks. Tools provided by plugins can be called through the desktop app's outward MCP, on this device only.
- **Unit**: the command line can update a plugin while Unit is running. A new optional management interface shows status, registers release packages and runs updates; it is off by default and is turned on in `unit.json`.
- Fixed the layout being saved to the wrong place when startup temporarily fell back to another Space. A plugin Space set as the startup target is now opened when it finishes loading late.
- Fixed the height of plugin views opened directly in the bottom panel, and stopped a chosen skill's full text from being pasted into the conversation.

## 2.12.2 (2026-10-02)

- **Real-time voice calls**, like GPT Live. When the input box is empty, the send button starts a call. The call runs in the Mini card with the agent's avatar, a hang-up button and a microphone picker. Hand work off to the agent during the call and it reads the result back when it's done. You can also type during a call and the text goes straight into it, and voice transcripts are corrected with what the real-time model actually heard. If the service drops the connection with an error, the call reconnects instead of ending, and results from work handed off during the reconnect aren't lost. Calls replace hands-free auto-send.
- **Voice settings are split into Voice calls, Voice input and Read aloud**, with separate voices for calls and for reading aloud.
- **Notes**: browse and restore earlier versions from ⋯ → Version history. Type footnotes directly, click a superscript to jump to its definition and hover to preview it. `:emoji:` shortcodes autocomplete as you type, and ⋯ → Copy as Markdown is new. Collapsible blocks can hold code, tables and other special content, and code blocks detect their language automatically.
- **Canvas**: objects snap and show guides when you drag or resize them near other objects. Shapes, frames and connections can be copied and pasted, and Mod+D duplicates them. Change the arrowheads on either end of a connection, drag an end to reconnect it, or drag a new connection out of a card's edge handle. Dragging a note from the sidebar onto the canvas adds an embedded card (hold Alt for a link card), and the context menu has Add note…. Canvases can be exported one way to JSON Canvas.
- **Turn a conversation into a note**: save a whole conversation as a note in one step, and add interactive blocks (```forsion-sketch) to notes. Charts and flowcharts in chat have a clearer look.
- **A calmer interface**: a lighter Ribbon, the status bar off by default, frame icons that light up only on hover, and an option to hide chat avatars. Scroll the Ribbon's Space and command areas to see more icons; scrolling follows your input and snaps when you stop, and … now opens on click. Spacing and type rhythm are tuned throughout, and message action rows show the time.
- **Sessions and onboarding**: Historian picks an emoji icon for each session, new sessions that haven't started hide the Agent Desk, and onboarding lets you choose the default background agent.
- **Backpack and submissions**: the avatar menu in the lower left has a new Backpack, where you can view and use items and vouchers from Forsion Cloud. You can submit plugins and manage your submissions right in the store, or from Settings → Forsion Cloud → Plugin submissions.
- **Easier updates**: core plugins check for updates together, the plugin market adds an npm channel, and each installed market plugin can update automatically. When an update is ready, a Restart to update entry stays on the Ribbon. If tasks are still running, Forsion asks whether to restart later or quit and update now.
- **Plugins**:
  - Plugins can declare required plugins. A plugin can't be turned on until the plugins it needs are installed and running. When a required plugin stops, the plugins that depend on it pause, and they resume when it comes back. Settings lists what's missing and links to it in the market.
  - Turning engine plugins on or off, updating them and uninstalling them no longer restarts the backend. A few packaging styles still need a restart, and Forsion says so when they do.
  - Plugin views can dock in the native bottom panel and switch between a launch layout and a project layout, like Coding Studio.
- **More reliable agents**:
  - Unattended runs such as Muse and automations no longer wait for answers or approvals that nobody is there to give.
  - After the engine restarts, interrupted tasks are no longer rerun from the start, and replies written before the interruption are kept. A normal exit waits for running tasks to wrap up.
  - Runs no longer retry once your subscription quota is used up, and Codex tells you when its quota resets.
  - Tool arguments with broken JSON are no longer run as empty arguments, and calls to tools that don't exist suggest similar tool names.
- **Models**: Codex direct connections support GPT-6.1 Sol.
- **Computer Use 0.6.1**: turning the plugin off and on repeatedly without restarting the engine no longer piles up process exit listeners.
- Fixed example messages in theme previews showing a date in 1970.

## 2.12.1 (2026-09-30)

- Fixed conversations failing when a plugin or custom tool has an invalid definition. Invalid tools are now isolated so other tools remain available, and feedback logs identify the affected tool and its source.

## 2.12.0 (2026-09-29)

- **New: HUMAN.md, a collaboration handbook between you and your agents**. Write down how you like to work together in a readable, editable handbook with two levels: the agent level holds working preferences that apply across projects (for example, "When there is a design choice, give me two comparable options first"), and the project level holds only the goals, division of work and acceptance criteria of the current project (for example, "I do the visual review before this release"), stored in the project's `.tangu/HUMAN.md` (a HUMAN.md already in the project root or in `.forsion/` is still read). When you give clear feedback, the agent updates the handbook itself, sparingly and with immediate effect, and leaves an update card in the chat that you can view, edit, undo or expand to see the reasoning; the card is still there after you reopen the session. The "Collaboration" tab on agent details and project details lets you edit the handbook directly, read the raw text, see the file location and browse the change history (the last 40 versions, kept on this device and never written into the project repository).
- Handbook boundaries: what you say right now always takes priority; the handbook only describes how to work together and grants agents no tool permissions; saving is version-checked, so it never silently overwrites your manual edits (on a conflict your draft is kept and you review the latest version before merging); undo only applies to an update that is still the latest version; and agents that share memory do not share each other's handbooks.
- **New thinking level: Ultra**. The thinking-level slider gets an eighth notch after Max (you can also type `/think ultra`): thinking is always at its highest, context goes up to the model's limit, and the agent proactively hands work that can run in parallel to several sub-agents at once. It is available only in local work sessions; web, Chat mode, external engines and team sessions don't have it. Each time you turn it on, a dialog explains that token use can be several times the usual and offers "Also switch this session to Full access" (unchecked by default, since parallel sub-agents each wait for your approval) and "Don't show this again". Sub-agent usage also counts toward the per-run cost cap.
- **Approvals now wait in a tray above the input box, and the agent keeps working while you decide**. Pending confirmations stack above the input box: the oldest is expanded and ready to approve, the rest are listed as rows (click a row to expand it), and the tray can be collapsed; the chat itself keeps a single line such as "N actions are waiting for your approval". When an action needs your approval, the agent parks it, carries on with the steps that don't depend on it, and runs it at the next step once you approve; it only stops and waits when it has nothing else to do. The agent's questions and plan approvals use the tray too (the plan text stays in the chat, the decision buttons are in the tray). After you move to the next card, its buttons are briefly on cooldown so a double click can't approve the next item by mistake. Sub-agents, external engines, the terminal TUI, message channels and Muse still wait for each approval in turn.
- **You can keep sending commands and messages while a task is running, and they queue**. `/compact`, `/refine` and the messages sent after them wait in the area above the input box and run one after another when the current run ends (click × to remove one, ↑ to take it back into the input box); before, `/compact` during a run only showed "Compression failed". The terminal TUI and `/retry` in the desktop app queue the same way.
- **New: Computer history (macOS only, off by default)**. Turn it on in Settings → Computer history to let Forsion record what you do on this Mac: app switches, window titles, URLs, changes to the text in the focused input field, and the names of controls you click and keyboard shortcuts you press. It never records raw keystrokes or screenshots, and password managers, Keychain, secure input fields and private windows are excluded automatically. Records stay on this Mac for 7 days; you can pause, exclude apps or sites, or clear them. Today's records show as a 20-minute timeline with real app icons, and you can browse the last 7 days. Agents read them through the `read_computer_history` tool (visible only when the feature is on, and unavailable in remote sessions, message channels and teams), and Muse also looks at a summary of the last few hours. Clearing the records does not delete conversations or Muse journal entries that already quoted them. Requires Computer Use 0.6 and the macOS Accessibility permission.
- **Tangu can work in the Chrome you are already using, and there is a new Tangu for Chrome extension**. Agents can now list, read and drive the tabs you already have open in Chrome, Edge or Brave (new `browser_tabs` tool; it needs remote debugging turned on in the browser, which asks "Allow remote debugging?" once per new connection). With the extension installed (Settings → Browser has three installation steps), reading, clicking and typing happen in background tabs without taking focus or showing the debugging banner, pages Tangu opens itself go into an orange "Tangu" tab group and need no approval, and you pair only once. Clicks and typing in your own tabs still need approval, and unattended runs such as Muse and automations never touch your browser.
- **Documents work out of the box**. The desktop app now ships Python with 15 pinned libraries for office and data work (python-docx, python-pptx, openpyxl, pandas, matplotlib, reportlab and more), so agents no longer run `pip install` on the spot when handling docx, pptx, xlsx and PDF files. It also bundles a LibreOffice conversion engine, so `read_document` reads doc, docx, xls, xlsx, ppt, pptx, odt, ods and odp by converting to PDF first and parsing real pages, with no separate LibreOffice install. Git is bundled on Windows and macOS too (Linux still uses the system git), and Windows includes the VC++ runtime the engine needs.
- **Project details can now run Git actions**: create a repository, commit (it lists every change first, then writes the message with the session's model and lets you edit it), create a branch (with a prefilled prefix) and push. Settings → General → Git sets the branch prefix (default `tangu/`), commit message guidelines and whether rewriting remote history is allowed, and agents follow them when you ask them to create a branch or write a commit; agents never create a repository or commit on their own. If a repository's own configuration can run programs (filters, hooks and the like), Forsion doesn't read its Git status until you choose "Trust and continue".
- **Agents can offer to turn what they build into a creation**. Web pages and tools made in a chat used to have no way into Creations. Now an agent shows a card when it fits: "Make it a creation" creates a folder in your Creations location and moves the session there to carry on, and "Add to Creations" takes in an existing project in place without copying it (project details has "Add to Creations" too). In any Space, a creation now saves a version after each run (desktop only).
- **Generative AI right in your notes**. Select text and use "AI ▾" in the toolbar, type `/ai`, or press Space on an empty line (turn it on in Settings → Notes → Behavior) to improve writing, fix spelling and grammar, shorten, expand, summarize, translate, continue, or give a custom instruction. The result streams into a preview first and nothing is written until you confirm (and the write can be undone). The selection toolbar and the ⠿ block menu also have "Ask Tangu", which hands the selection to the side chat, and every assistant answer in a chat has "Insert into note" to put it back into a note in one step. When Tangu edits a note you have open, the changes are marked in the text and a bar at the bottom shows "Tangu changes: N" so you can review each one, revert all or keep them.
- **Links and formatting in notes, a big batch of improvements** (benchmarked against Notion and Obsidian): the backlinks panel lists each mention with its context and turns unlinked mentions into links in one click; `[[` completion puts recently used notes first and supports `#heading`, `#^block` and aliases; `#tags` render as clickable pills with completion; renaming a note on web and mobile now rewrites `[[links]]` across the whole vault; `==highlight==` and `%%comment%%` preview live, and `<kbd>`, `<sub>` and `<sup>` are editable in place; the note ⋯ menu adds full width, small text and a page font (default, serif or monospace), and you can lock a page; cursor and scroll position and fold state are remembered per note on this device.
- **Editing and canvas improvements**: in-page find supports replace, replace all, match case and regular expressions (source mode too); tables support continuous editing with Enter, Tab and Shift+Enter, and the block menu has a "Table" section; Cmd/Ctrl+D duplicates a block, Shift+↑↓ extends the selection by block, and Alt+Enter follows the link at the cursor; the status bar now counts visible text only and adds word and selection counts. On the canvas, cards, shapes, frames and connectors can have colors, dragging to the edge of the view pans automatically, and holding Space pans while Cmd/Ctrl + =/-/0 zooms. A batch of save and sync fixes for problems that could lose or overwrite content also landed.
- **Muse and background agents are easier on you**: Muse decides on its own how long to sleep based on your routine (any activity from you wakes it, and rule-triggered wake-ups and due schedule items still wake it); Muse and automations that use the cloud default background model have their own background quota, so they no longer eat into your chat quota, and when it runs out they pause by default unless you choose to continue on the main quota (requires server 2.3.21); each Muse cycle now starts a new session, so the opening context no longer snowballs from cycle to cycle and each cycle costs fewer tokens; the Muse Space previously failed to render and now does; and Spaces that agents build for themselves can read and update their own data (to-dos, schedule, Library) and render from it.
- **The Automations Space is now a node canvas**. First-run templates (daily reminder, agent briefing, notify on a new table row, one-click agent) get you started; the canvas can be dragged, panned, zoomed and auto-arranged, and each node edits a trigger or a notification / agent / database / tool step; new rules are saved paused; notification titles and bodies can insert date, time and trigger-row variables; each run has an expandable ledger with step summaries and full errors (a trial run really executes); and deleting an automation can be undone for 5 seconds instead of asking for confirmation.
- **Context ring details**: click the context ring in the input box to see a color-coded segmented bar (the striped end is the space reserved for auto-compaction), how much room is left before auto-compaction and a "Compact now" button; click the header to expand a breakdown (history, tools and this turn, system prompt, memory, project and files, skills and more). When signed in to Forsion, a "Forsion quota" section at the bottom shows today's and this week's usage as percentages, a countdown to the daily reset at 00:00 Beijing time and the weekly reset time, and turns to a warning color when 15% or less is left.
- **Images, audio and video show up directly in chat**: a paragraph in an assistant message that contains only `![[…]]` is rendered in place as an image or a media player, for both vault-relative paths and absolute paths outside the vault (local desktop sessions only; files over 50 MB fall back to a reference bar).
- **Tangu can operate your Android phone (experimental)**. After you turn on "Allow Tangu to operate this phone" in Settings → Advanced → Experimental features in the Android app (and confirm in the system dialog), Tangu can use system capabilities in conversations started on the phone, such as opening apps and maps; it asks once more before opening apps other than the browser and maps. Only tasks started on the phone itself can drive the phone, accessibility-based screen reading and tapping is not included yet, and remote drivers such as the computer, WeChat or Muse are not supported.
- **Settings has a new top-level page, "Forsion Cloud"**, so you can take care of your account without leaving the desktop app: Account (photo, nickname, linked phone and email, membership tier), Quota & points (today's and this week's quota, quota reset cards, points and top-ups, background quota, invite and redemption codes), Security (re-link, change password, sign out everywhere, delete account), Usage and Feedback. AI quota is shown only as the percentage left. These pages update with Forsion Extend.
- **Announcements are new, and automatic points deduction is retired**. When Forsion posts an important notice, a card pops up when you open the desktop app and doesn't come back once you choose "Got it" or close it; links in announcements open in your browser. Using a quota reset card now plays a quota-restored animation. "Pay with points automatically" is gone: when your AI quota runs out, points are no longer spent to keep going, and points can still be exchanged for reset cards (updates with Forsion Extend 0.7; requires server 2.3.26).
- **Computer Use**: fixed agents having no computer-use tools at all on a fresh Windows install (the bundled plugin was off by default and the helper lacked the VC++ runtime); the macOS helper is now signed with a fixed certificate so updates no longer drop its Accessibility permission, and after upgrading from an older version you need to grant Accessibility to tangu-computer-use once more in System Settings; the automatic Mini window no longer follows the cursor, now sits in the top-right corner where you can drag it, and returns to the Forsion window you started from when the run ends.
- **The first-run guide has a "Local environment" step again, and Settings has a "Local environment" page**. The guide lets you choose the official source or a mainland China mirror (recommended by time zone, system language or IP region) and checks local tools such as npm, git and docker; the page under Settings → General puts the developer tools list first and lets Tangu install what's missing. One-click install on Windows no longer hangs (install commands run non-interactively, and a download page is offered when there is no package manager).
- **A large batch of interface polish** from two rounds of UI/UX review: in Settings, the backend mode card only edits a draft and switching takes a button that states the consequences, instant toggles no longer overwrite settings you are editing, items that need a restart appear in a sticky save bar, and settings can be searched; "Restore default layout" can be undone; dates and times are formatted consistently and labels follow one wording and punctuation style; the Calendar and Creations no longer flash a skeleton on first open; in-app notifications can have a custom duration; the Inbox left column can be resized; the first day of the week in Calendar follows the language (Monday in Chinese, Sunday in English, adjustable in Calendar settings). After installing or uninstalling a plugin in the Settings window, the main window follows right away without a refresh, and a "Restart backend" button appears when one is needed.
- **The changelog now has an English edition** that follows the interface language (a version missing from the English file shows its Chinese text).
- **A NoExtend desktop installer is now available** on macOS, Windows and Linux alongside the standard installer with Forsion Extend. Both variants keep the same app identity and local data. NoExtend has its own update feed, so later updates stay on that variant.

- Permissions for Load in Forsion and desktop shortcuts now also check when the folder was created, so a folder deleted and recreated at the same path no longer inherits the earlier permission. Permissions saved by older versions lack this record and need to be confirmed once: opening such a shortcut asks you to choose Add to desktop again in Creations, and the Sandbox panel in the Coding Studio asks you to choose Load again.
- **The device page (this computer's Forsion opened from another device) is safer**. The following now only work on this computer itself: installing plugins; changing external engines, messaging channels, model providers, web search, hooks and approval rules; permanently deleting sessions or messages in a session; listing read-aloud voices; and emptying the notes trash or permanently deleting items from it. Trying them on the device page shows "This action is only available on that device itself, not over a remote connection". Archiving sessions still works.
- Tasks started from the device page run at most in the "Auto edit" approval mode by default, even when "Full auto" is selected. On the device page, approval cards can only be approved or rejected as is: the command can't be edited and "Always allow this session" isn't offered. Sessions from the device page can't use the filesystem root, the home folder or a folder holding protected configuration as their working folder.
- The host files the device page can browse are limited to the working folder, the notes vault and the project folders this computer already has; after the update, sessions whose folder was changed from the device page, and project sessions started by device-page tasks, no longer widen what can be read. A project you later open elsewhere on this computer by other means (for example from the command line) becomes browsable on the device page once you pick its folder with "Add local project" on this computer. Right after updating, the device page may briefly report that the engine isn't ready.
- Tasks started from the device page also can't create or change this computer's agents, skills, working notes, long-term memory, schedules or automations. Those changes affect every later conversation on this computer, so make them on the computer itself. Conversations driven from the device page aren't written into long-term memory by Historian either.
- On the device page, a session's approval mode can only be made stricter, not looser; a session that never had one can only be set to "Read only".
- Device-page sessions also can't use an app's own data folder as their working folder (~/Library on macOS, AppData on Windows, ~/.config on Linux and similar). Projects in cloud drives (Dropbox, OneDrive, Google Drive and others) and in iCloud Drive are unaffected.
- Agents can no longer read Forsion and Tangu configuration and secret files, including config.json, .env, MCP and model provider settings, the WeChat channel token, plugin settings, the agent browser's sign-in data and Forsion's app data folders. This applies to conversations on this computer too; reading them from the command line needs your approval.
- Shortcuts (symlinks) in an agent's private Library folder that point outside it can no longer be read.
- The local engine now uses its own local token instead of your Forsion account token.
- MCP: the server names `dev` and anything starting with `dev_` are reserved for built-in developer tools. Existing servers with those names stop loading and show an error in their status; renaming them brings them back. Error and text results from MCP tools are marked as external data before they reach the model, and images they return are treated as untrusted content.
<!-- P1-K5 -->
- **This computer's device credentials are now encrypted**. The pairing credentials behind "Allow other devices to connect" and the token for an external engine are now kept in the system keychain (macOS Keychain, Windows DPAPI, or GNOME Keyring or KWallet on Linux) instead of in plain text in a configuration file, and they no longer appear in the configuration the app's interface can read. They move over automatically the first time you start the new version.
- On macOS, after an update the system may ask for keychain access the first time Forsion reads these credentials. Choose "Always Allow". If you deny it, this computer won't switch to a new device identity and won't fall back to storing them in plain text; it only stops connecting to your other devices for now (direct LAN connections keep working). The system won't ask again while Forsion is running, so the notice offers "Restart Forsion": restart and choose "Always Allow" to recover. If the saved credentials can no longer be decrypted (for example, the keychain was reset), click "Retry", or confirm "Re-register this device" in the system dialog (your other devices will need to trust it again).
- If the token for an external engine can't be read, the external connection panel in Settings › Connection shows a notice. You can retry, restart, or enter the token again.
- On Linux without a usable system keyring (for example, no GNOME Keyring or KWallet installed), these credentials are stored as before and the device switcher shows a notice. Remote sessions can't be turned on in this state.
- What encryption covers: the Windows and Linux keychains aren't isolated per app, so other programs running as the same user may still read them. It protects against the credentials being read straight from a configuration file or carried off in a backup or sync copy.
- If you go back to an older version of Forsion, this computer registers again as a new device and your other devices need to confirm it again. You'll also need to re-enter the token for an external engine.
- The LAN pairing prompt, the repeated-crash dialog, the download-complete notification and the titles of system file pickers now follow the interface language. They used to always be in Chinese.
<!-- /P1-K5 -->

<!-- P1-K1 -->
- **Approval cards now say which device a request came from**. When a task started from another device (a phone or the device page) asks for approval, the card shows its source under the title: a device registered to your account and recognized by the server appears as "From a remote session · device name" (the name it was registered with; renaming it later doesn't change this. If that name has only invisible characters, it shows "a registered device"); clients that can't be tied to a specific device, such as the device page in a browser or the web app, appear as "an unidentified client on your account", and LAN-paired devices and peer-to-peer connections are labeled too. Tasks started on this computer show nothing extra. Recognizing specific devices requires server 2.3.24.
- The device switcher no longer lists phones. A phone only drives your computers and doesn't accept connections, so it used to show up as a device that was always "offline".

<!-- P1-K10a -->
- The session workspace (the files panel, attachments you send and artifacts you download, including when you use this computer remotely from the device page or your phone) only reads and writes files inside the workspace: shortcuts (symlinks) that point outside it are never listed, downloaded or written through, even when the whole session folder has been replaced by one, and a named pipe in the workspace no longer makes requests hang. Workspaces synced to the cloud skip such shortcuts too when pulling attachments and sending artifacts back.

<!-- P1-K4 -->
- **New "Allow remote sessions" switch**, in Settings › Remote sessions and under "Allow other devices to connect" in the device switcher. When it's off, other devices (a phone, another computer, the device page in a browser) can still view sessions, answer approvals and stop tasks, but can't start or continue sessions on this computer, upload attachments, or hand a Muse to-do over to Muse; turning it off doesn't stop tasks that are already running. Until now, having "Allow other devices to connect" on was enough for other devices to start tasks here; from this update they need this switch too.
- If "Allow other devices to connect" was on when you updated, "Allow remote sessions" is turned on as well and "This account's browsers and web app" is marked as allowed in advance, so the device page keeps working. To tighten this, revoke it in Settings › Remote sessions › Allowed devices: browsers, the web app and P2P connections can then only view, answer approvals and stop tasks, and this computer won't ask again until you choose Allow in the same place. (If you weren't signed in to Forsion when you updated, you'll confirm it once on this computer the first time the device page in a browser starts a task.) On new installs, and if you never turned on connecting, it's off by default.
- **The first time another device asks to run sessions on this computer, this computer asks you to confirm**, showing the name the device was registered with, its type and its registration date. Devices that aren't in your account's device list are refused without a prompt. Device pages opened in a browser, the Forsion web app and older app versions can't be told apart, so they share one entry, "This account's browsers and web app", which is confirmed once the first time it asks. P2P connections from the device switcher use this entry too, but they never ask: to let a P2P connection run sessions, allow this entry in Settings › Remote sessions on this computer (or open the computer once through Relay). After you decline, you won't be asked again for 10 minutes; if no one answers a prompt within 2 minutes, it won't come back for a minute. Every allowed device is listed in Settings and can be revoked at any time. When a request is refused, the device page now says why (declined, revoked, that computer isn't signed in, the device isn't in your account, too many pending requests and so on) instead of always saying it's waiting for confirmation.
- **New "Highest approval mode for remote sessions"** (Readonly, Auto edit or Full auto; Auto edit by default). Sessions started from other devices, including the device page, never go above it, and it can only be changed on this computer. Choosing Full auto requires ticking "I understand the risk" and confirming: commands in remote sessions are then no longer checked one by one, and approvals are no longer guaranteed to come from a person.
- This switch only covers Agent sessions: while "Allow other devices to connect" is on, paired devices and devices signed in to the same account can still browse files in this computer's working folders and read and write the vault from the device page, as before.
- Remote sessions can't be turned on while the device credentials aren't stored encrypted (for example, on Linux without a usable system keyring). Clearing desktop data also resets the remote session switch and the allowed devices.
<!-- /P1-K4 -->

<!-- P1-K3 -->
- **This computer now shows a system notification when a remote session needs your approval**. When a task running here from your phone or the device page needs an approval or an answer, you get a notification such as "Remote session from Pixel 9 needs your approval" even if the Forsion window is closed. It only names the session and the tool, never the command itself, and has no "Approve" button: click it to open the session and decide there. New requests in the same session within 30 seconds are grouped into one notification, and the notification is withdrawn once the request is handled elsewhere. Tasks started on this computer are still only shown in the window.
- **If nobody responds within a minute, your phone's inbox gets a reminder**. When a remote session's request has been waiting on this computer for a minute, your account receives an inbox message "An agent is waiting for you" (it only contains the computer's name and the number of items, no session content). Open the inbox on your phone to see which computer is waiting and how many items there are. Opening that session straight from the message comes in a later release, once your phone can open sessions that live on your computer; until then, "Open session" in the message only works for sessions your phone already lists. There is at most one reminder per session every 10 minutes, and reminders are archived after 24 hours. While the phone app is in the background or closed, the reminder doesn't pop up on its own; you'll see it the next time you open the app (real push notifications come in a later release). Requires server 2.3.24.
- **The session list shows a "waiting for you" dot**: sessions with an approval or a question waiting for you get a small warning-colored dot on the corner of their icon (it takes priority over "running" and "unread"), and hovering shows how many. It also lights up for sessions you haven't opened and sessions started from another device.
- **Actions that touch protected configuration can only be approved on the computer running them**. Actions that would change Forsion's local configuration or credentials can now only be rejected from a phone, the device page or a messaging channel, not approved (they could be before); the approval card explains why. You can still approve them on this computer. In a messaging channel (such as WeChat) you're told right away to approve it on the computer, and once you do, the task's result is still sent back to that chat.
- Messages with an expiry date in the phone inbox are now archived automatically once they expire, the same as on desktop, and the inbox is refreshed as soon as you return to the app.
<!-- /P1-K3 -->

<!-- P1-K2 -->
- **New emergency stop**. Press ⌃⌥⇧. (Ctrl+Alt+Shift+. on Windows and Linux), choose "Stop all remote tasks" in the menu bar icon, or click "Emergency stop" in Settings › Remote sessions to immediately end every task on this computer that you didn't start at the keyboard: remote sessions from your phone, the device page or other computers, tasks from messaging channels such as WeChat, and Muse and automations. Background processes they started are ended too, and to-dos you handed to Muse from your phone that haven't been finished go back to pending. Conversations you started on this computer are not affected. It works offline as well, and a notification tells you what was stopped.
- **After an emergency stop, remote access stays locked, even across restarts**. While locked, other devices can only view sessions and stop tasks. They can't start, continue, approve or change anything, pair new devices or open direct connections, and your phone and the device page say "Remote access to that computer is locked. Unlock it on the computer itself". Muse, watch rules and Agent schedules on this computer pause too; anything that came due runs after you unlock. You can only unlock on this computer. Choose "Unlock…" in the menu bar or in Settings and verify it's you. Macs with Touch ID use Touch ID. Without Touch ID, administrator accounts enter the login password, and standard accounts, Windows and Linux confirm in a dialog. Clearing desktop data doesn't remove the lock.
- **The menu bar shows remote sessions**. While a remote session runs on this computer, the menu bar icon shows "Remote" and the menu says "Remote session running · device name" (and notes when an approval is waiting for you); while locked it shows "Locked". A notification appears when a new device starts a remote session (at most once every 10 minutes per device).
- You can change or turn off the emergency stop shortcut in Settings › Remote sessions (pressing the current shortcut while recording a new one doesn't trigger an emergency stop). If another app has taken the shortcut, both the menu bar and Settings say "Emergency stop shortcut unavailable", and you can still stop from the menu bar.
- While a remote task is running, this computer won't go to sleep when idle, regardless of the "Stay awake while sessions run" setting (closing the lid still puts it to sleep).
<!-- /P1-K2 -->

<!-- P1-K6 -->
- **On your phone, you can now choose to run Tangu on one of your computers** (that computer needs "Allow other devices to connect" turned on). New chats then run in that computer's real folders (in its default workspace unless you pick another), and the Agents and models offered for new chats are that computer's. Approvals, progress and artifacts come back to the phone through the Forsion cloud. Settings, the inbox and automations stay on the phone. Your choice is remembered the next time you open the app.
- Each conversation stays on the computer it was started on. Switching where to run later only affects new conversations: messages, approvals, stopping and files for existing ones still go to their original computer, including after you reopen the app. Conversations on different computers can run at the same time, and one computer going offline doesn't affect the others.
- When that computer is offline, its Forsion engine isn't running, it rejects the connection, or it can't confirm this device, a notice above the input box says which one. A task that was running while the connection dropped isn't marked as failed, and it picks up where it left off once the computer is back. The phone reconnects on its own when the connection returns, with no need to retry. For problems that aren't retried automatically, such as this device not being recognized or its credentials being rejected, the notice has a Retry button. If that computer refuses only one action (for example, it's still waiting for you to allow this device there), only that action fails, and viewing sessions and receiving new messages keep working.
- While running on another computer, approvals can only be approved or rejected as is, and hard-deleting sessions, rewinding messages, restoring code checkpoints and external engines aren't available. Image thumbnails load through the relay, and attachments are limited to about 9 MB per send.
<!-- /P1-K6 -->

<!-- P1-K8 -->
<!-- Integration note: actually switching to the picked computer is wired by K6-S2 (setFocusTarget, via UnitsSheet's selectRunLocation, a no-op today); until then picking a computer only registers the phone, asks for trust and probes the engine. -->
- **Choose where to run in the Android app**. The devices sheet at the bottom of the left drawer now has three parts: "Run on" lists Forsion cloud and every computer on your account, with whether each can be used right now (available, engine not running, offline, waiting for that computer to allow this phone, declined, remote sessions turned off, and so on); "Open device screen" moves into a second, collapsible part and works as before; "This phone" shows this phone's registration. Phones no longer appear in the list.
- The first time you pick a computer, the app registers this phone as a device on your account and asks that computer to allow it. The prompt appears on the computer, and the phone shows "Allow this phone on "computer"" for up to two minutes. Registration only happens the first time you pick a computer, so the feature adds no device if you never use it. You can remove the registration under "This phone"; computers stop trusting this phone after that. Removing it switches back to Forsion cloud first, and the phone isn't registered again in the background; that only happens the next time you pick a computer.
- The phone's device identity is kept in storage encrypted by the Android Keystore. It never passes through the web layer, is never logged, and is left out of system backups and device transfers. Each Forsion account gets its own identity. After reinstalling the app or clearing its data, the phone registers again with a new identity and has to be allowed on your computers again.
- Requests to your computer get this phone's identity attached by the app at the system level, so the computer knows which phone is acting. If the identity can't be obtained, the request is not sent. A lost connection or a temporary server error is treated as offline and picks up again once it recovers, an expired sign-in asks you to sign in again, and an outright refusal shows "This phone couldn't verify its identity". With an older server the app shows "The server is too old to run from a phone" and doesn't add this phone to your device list. Reloading the app also closes any open connections to your computers.

<!-- P1-K10b -->
- When you use this computer remotely from the device page or your phone, reading the background agent settings now only returns whether Historian and Muse are on and how often they run. Historian's custom and default prompts, the folders Muse may read, the models both use, Muse's active hours and token budgets, and notification and escalation settings are no longer sent to the remote side. This does not cover Muse's permission level, heartbeat interval or persona, which the remote side can still read (the device page's Muse page shows the permission level). On the device page, Settings › Agents › Background agents is now read-only and says these can only be set up on this computer (it used to show every setting, but changes could not be saved).
- Read-only git commands such as `git status` now ask for approval when the workspace contains a planted, fake git directory. Before, an agent could use such a directory to run commands as you without any approval, and a remote session could use it to raise its own approval limit. Read-only git commands still run without approval in normal repositories, git worktrees, submodules and folders that are not in any repository.
<!-- /P1-K10b -->

<!-- P1-KF -->
- **System notifications, prompts and the tray menu now use the app's language**. When the app picked Chinese from your system language or region without you choosing a language in Settings, remote session approval notifications, the "Remote session request" prompt and the tray menu could still show up in English (and the other way round). Before the Forsion window opens, for example in the tray menu right after launch, the last app language is used.
- In the phone's "Run on" list, cases where that computer won't show a prompt at all (it isn't signed in to Forsion, it can't find this phone in its account, too many requests are waiting, nobody answered the last prompt, and so on) now say why right away, instead of showing "Allow this phone on "computer"" and waiting for two minutes. Only a computer that chose Don't allow shows "You can ask again in 10 minutes". If the prompt on the computer closes without an answer, the phone stops waiting and asks you to tap again. If a computer couldn't be reached earlier, tapping it again shows its current answer instead of staying on "Can't reach it right now". When the prompt on the computer times out, the phone says nobody answered instead of still asking you to allow it there.
- When that computer refuses something while you run tasks on it from your phone or use its device page, the message also gives the actual reason instead of always saying it's waiting for that computer to allow this.
<!-- /P1-KF -->

<!-- P1-M1 -->
- **Agents on your computer can now find files you attach from your phone (or the device page)**. The file already reached that computer, but in sessions that run in a folder on the computer the agent didn't know where it was and had to search the whole disk. Now the file's location on that computer is handed to the agent with your message, just like a file dragged in on the computer, and the agent reads it from there. When you reopen the session, a file tag for it shows at the start of the message. Small files picked with "Add › File" in sessions that run in a folder on the computer work the same way. If a file uploads from your phone but the message itself isn't sent, the file isn't attached to the next message you send on the computer.
- Conversations run on this computer from your phone or the device page no longer flow automatically into background agents and other conversations on this computer: the recent session titles, daily log summary and activity that Muse sees leave them out, and the related past excerpts that local conversations attach automatically no longer come from them (you can still find them when you ask an agent to search your history in a local conversation). Remote conversations also no longer write to an agent's daily log (neither Historian nor the agent itself), in line with them not writing long-term memory. A conversation from this computer that you continued or renamed on your phone is treated the same way: when you carry on with it on the computer, Historian no longer writes daily log entries, long-term memory or working-note suggestions from it (titles and summaries still update). A note you add when rejecting a background agent's pending action on your phone is no longer written to that agent's daily log.
- When you use this computer remotely from the device page or your phone, the agent list you get no longer includes each agent's persona and developer instructions (both fields are empty when you open an agent's profile on the device page; agents could already only be changed on that computer), and the approval mode shown is the one that actually applies to remote tasks. The Muse status you get no longer includes local folder paths, the run budget or error details.
<!-- /P1-M1 -->

<!-- P1-M1 -->
- **See and download a remote session's files on your phone**. After you switch Tangu on your phone to one of your computers, the Workspace panel on the right starts with a "Session files" group that lists the attachments and outputs this session has on that computer, including attachments you sent from the phone, each with a download button. That computer's project folders are still listed below it. Files here can't be deleted while you run on another computer.
- **The download button in the Android app now actually saves the file**: it goes to the phone's Downloads folder, and a message shows the name it was saved under (files with the same name are numbered automatically). Before, tapping it did nothing. The phone can save up to 50 MB at a time and tells you when a file is larger; this requires Android 10 or later.
- **Your phone now shows where an approval was answered**. When a task started from your phone is approved or rejected directly on the computer, the outcome line in the phone's chat reads "Approved on the host computer (computer name)" or "Rejected …"; approvals answered on another device show that device's name, and the ones you answered on this phone aren't labeled. Collapsed approval cards also show the computer name, and connection notices use the computer's name instead of "your computer".
- While your phone waits for a computer to allow it, the "This phone" row already shows its registered name instead of "Not registered yet".
- After the connection to a computer drops and reconnects, replies that were already shown are no longer occasionally shown a second time.
<!-- /P1-M1 -->

<!-- P1-K7a -->
- **See your computers' sessions in the phone sidebar**. Below the session list in the left drawer, each computer on your account now has its own section. Each lists that computer's recent sessions (including ones started on the computer itself) and shows its current state: online, offline, agent engine starting, engine not running, remote sessions turned off, waiting for that computer to allow this phone, and so on, each shown differently. An offline computer shows only its name and state, and its sessions come back once it's online again. Tap a session to open it on the phone and carry on; approvals, stopping and files go to that computer, and they keep going there after you switch new sessions to the cloud or another computer. These sessions are fetched live while the app is open and aren't stored on the phone. From the phone you can rename and archive them but not delete them for good. Until the phone has picked a computer once (so it isn't registered yet), each section only shows the computer's state; sessions appear after that.
- **New chats show where they will run** (in Chat mode too), right above the input box: the cloud or a computer, plus that computer's current state. Tap it to open the "Run on" sheet. The place you pick is remembered: new chats go back to that computer by default only while it's online and available, and use the cloud otherwise. Sessions created on a computer no longer carry the phone's notes vault path, cloud project name, external engine, or image and vision model settings.
- "Open session" in the inbox reminder about an agent waiting for you now opens that session directly, without first switching the phone to that computer.
- When a computer refuses to create a session (for example, remote sessions are turned off there), the message now says why instead of only saying the session couldn't be created.
- **With "Allow other devices to connect" on, the desktop app now reports its agent engine state (running, starting, not running) to your account**, so the phone can tell "the computer is online but its engine isn't up" from "ready to use". The desktop main window, the web app and the device page don't show these sections or the "Run on" pill.
<!-- /P1-K7a -->

<!-- P1-G5 -->
- **On a Mac, commands approved in a remote session can no longer change this computer's Forsion settings**. When a task started from your phone or the device page runs commands on this Mac (`run_bash` and background processes), they run inside a system write protection. They can't write Forsion settings and sign-in data (including the highest approval mode for remote sessions, the allowed devices list and the emergency stop state), agent configuration, skills, plugins and hooks, `.tangu` folders in projects, shell startup files such as `~/.zshrc`, dotfiles in your home folder such as `~/.gitconfig`, `~/.config` or `~/Library/LaunchAgents`, and neither can any program the command starts. The workspace, agents' Library folders and cache folders such as `~/.npm` stay writable. Before, with the host sandbox off (the default), a command you approved on your phone could rewrite these files directly, for example to raise the remote session's own approval limit, and the command itself (`python3 fix.py`, or `npm install` with an install script) may not have made that obvious. Tasks started on this computer are not affected, and with the host sandbox on, its own sandbox applies as before.
- In remote sessions, tools that set up their own sandbox (such as `swift build` or `swift package`) can't start it inside this write protection and fail; the tool result suggests adding `--disable-sandbox` or running them on this computer. If the system's write protection isn't available, commands from remote sessions are not run and the reason is shown; they never run unprotected. Background processes started on the computer without this protection no longer accept input from a remote session. Each remote command takes about 9 ms longer to start.
- Forsion now reads a project's Git status (the Git status attached when a task starts, and the project details panel) inside this write protection no matter where the task was started, and so do Git commands an agent may run without approval (such as `git status`). A Git filter or similar program a remote command left in the repository still runs, but can't change the files above; if the protection isn't available, Forsion skips these Git reads and such commands need approval. On every platform, `git status` and similar commands need approval when the repository's own configuration sets up programs Git would run (filters, Git LFS extensions, fsmonitor, hooks, external diff and the like). On Linux and Windows, Forsion no longer reads the Git status of a repository that configures a filter or a Git LFS extension, and the project details panel shows no Git information for it.
- **Linux and Windows don't have this protection**: a command you approve on your phone can change Forsion settings on this computer, including the highest approval mode for remote sessions, and the command may not make that obvious. Settings › Remote sessions now says so. On Linux, setting "Local command and file sandbox" to "Workspace writes only" prevents it; Windows doesn't have such a sandbox yet, so only approve commands you understand.
<!-- /P1-G5 -->

## 2.11.4 (2026-09-23)

- **New "PROJECT details"**. In the Tangu Space, when the current session belongs to a local project folder (including the Tangu default folder, but not the vault), the details panel on the right turns into a project page, just like TEAM details: "Agents" lists the agents and teams that have worked in this project, and you can start a new session with any of them or set one as the project default; "Git" shows the branch, how far it is ahead of / behind upstream, changes and recent commits, and opens the project in a terminal with one click.
- Under "Configuration" on the project page, you can edit the project instruction file AGENTS.md (create `.tangu/AGENTS.md` with one click if it doesn't exist, or let Tangu read the project and generate it for you), manage project skills, view approved plans, and set the project's default agent or team, model, thinking effort and approval mode. These defaults stay on this device and are never written into the project repository; they are applied automatically when you start a new session in this project.
- **New side chat (/btw)**: ask a quick side question with the current session's context. The answer appears in a floating panel that follows the session and is never written into the main conversation, and you can ask even while the main task is running. Type `/btw`, click "Ask aside" in the text-selection toolbar, or press ⌘; (Ctrl+; on Windows) to open it; if an answer is useful, click "Quote in chat" to attach it to the main conversation's input box without overwriting the draft you're writing. Side chat counts toward your quota too; the web and mobile apps require a server update.
- **Shell code blocks in chat can now be run directly**. bash / sh / zsh code blocks get a "Run" button that opens a new terminal in the bottom panel to execute them (commands that ask for a password still take input as usual); when it finishes, the output and exit code are sent back to the session automatically and the agent picks up from there. Note that the output is sent to the model as-is. Shell code blocks in notes can be run too, but their output isn't sent back. Desktop only.
- **Databases now have record bodies and page previews**. Each record can hold a body of text: click the open button in the first column to view and edit it in a side, centered or full-page preview, with previous / next navigation, and the open mode is remembered per view. Also new: list view, view duplication and search across properties. Databases that contain record bodies can no longer be edited by older versions of Forsion, so update all your devices together.
- **Smoother database editing and a more consistent interface**: cells support typing directly, arrow-key navigation, continuous editing with Enter / Tab / Shift+Tab, and Esc to cancel, and confirming a candidate in a Chinese input method no longer submits by mistake; single-select / multi-select menus can be searched, navigated with the keyboard, and used to create new options; editing a database embedded in a note no longer exposes its Markdown source. Font sizes, selection outlines and icons across the grid, menus, toolbars and record pages now follow one system; auto-fit, grouping and row folding move into the "Layout" section of view settings, and the cover picker has been reorganized.
- **Global skill library**. The long skill list in Settings becomes a "Global skills" library: grouped by source and searchable, it lets you read SKILL.md and its bundled files, and supports creating, importing from a folder, duplicating, editing, disabling and deleting skills (deletions keep a backup); skills that ship with the app are read-only, but you can duplicate one and edit the copy. Skill details now render their body as Markdown, and code blocks there have only a copy button, no "Run" button.
- **Agent management moves into the Agents Space**. Creating agents, setting the default, reordering and deleting all happen in the Agents Space, and the roster is now a collapsible, resizable left sidebar; each agent's skill panel separates its own skills from inherited ones, with Auto, Custom or Off modes, and you can disable a specific skill for a single agent. Settings for background agents (Historian / Muse) now take effect only after you click "Save", and your input is kept if saving fails.
- **Agents can borrow each other's skills**. Coding's web-building skill can now be borrowed on demand by other agents (for example, to build a web page in the Tangu Space), and agents also know which teammates they can hand work to or discuss things with. Lent skills carry a "Shared" tag in the list; for your own agents, add `shared: true` to a skill's SKILL.md to share it.
- **Redesigned onboarding**: instead of carrying over settings one by one, it now comes down to a few key choices — connecting services, default model, appearance, working directory and optional device permissions — with entry points to everything else on the finish page. The default model picker is grouped and searchable just like the chat box's model menu, and you get a live preview while picking a style, color scheme and font for the appearance.
- **A more compact, consistent interface throughout**: font sizes, corner radii and spacing everywhere follow a single hierarchy, and menus and popovers use lighter, closer shadows and open with a subtle fade-and-expand. The raised / flat toggle in "Appearance" stays, with raised as the default.
- **Support for GPT-6 Sol / Luna and Claude Opus 5.5**. Signing in with a Codex subscription now lets you see and pick GPT-6 Sol / Luna, and thinking effort is sent at the levels each model actually supports (Sol / Luna can turn thinking off); when you connect Claude Opus 5.5 with your own API key, thinking is always on, choosing "Thinking off" no longer errors, and thinking summaries are visible between tool calls.
- **Context window capped at 272k by default**. Models with a 1M context now use only up to 272k by default; when you need a longer context, switch "Context limit" in the chat box's model menu to the maximum (applies to all sessions with that model; adjustable on desktop only). If you had set a low auto-compaction threshold, compaction will kick in earlier accordingly.
- **Feedback replies now arrive in your Inbox**. After you submit feedback, each reply is delivered to your Inbox as a message; open it to see the full exchange for that feedback and all its replies, and reply directly, with images, text or JSON files attached. Desktop only; requires a server update.
- Agents no longer stuff work logs into long-term memory: a single memory over 300 characters is rejected with a hint to record it in the work log instead, updating an old entry edits it in place rather than appending one "correction" after another, and Dream memory consolidation no longer keeps failing when there are many memories. Long entries already saved are not shortened automatically; you can trim them manually in the memory panel.
- Session titles arrive faster: within seconds of sending a message, the session is titled from what you said, without waiting for the reply to finish; titles you've changed manually are never overwritten.
- For your own agents, you can rename the folder directly in the header of the details page, and references in related sessions, teams and channels are updated along with it; built-in agents, agents synced to the cloud, agents provided by plugins, and agents that are currently running can't be renamed.
- The mode menu no longer lists every agent in one long row: switching agents now lives in a "Current agent ›" submenu to the right of "Standard mode". The old "Group chat mode" entry has been renamed "Team mode" everywhere, with its description updated to reflect how parallel work happens now.
- Opening skill details from a sidebar such as Tangu details now temporarily covers the current content and offers a "Back" button, and your scroll position and drafts are still there when you return; in the main area it opens in a temporary tab alongside.
- When the chat column is very narrow, the input card switches to a compact style (shorter placeholder, icon-only stop button); in short conversations the last message sits close to the input card instead of across a big empty gap.
- After a reset card is used successfully, a quota restore animation plays: the card lights up, today's and this week's quota refill in turn to their actual values, and the number of remaining cards is shown.
- Images that sit on their own line in a note can be dragged directly, with no need to find the ⠿ handle; a single click still selects the image.
- When you ask Tangu to "Merge conflicts" and a conflict copy is only a subset of the original with no unique content, it now deletes the copy directly (canvas and table notes included) instead of leaving you to delete it by hand. Sync also no longer creates a conflict copy when another device rewrites the same content verbatim.
- Themes: the built-in design language "Zhi" is retired, and anyone using it moves back to Genesis; the color scheme of the same name is now called "Clear blue". Theme cards and Glass settings now have full English text, and agent portraits with hard-to-read text under some color schemes have been fixed.
- Fixed: in direct chats with an agent, the approval mode / thinking effort shown in the input box didn't match what was actually in effect (for example, showing "Approve for me" while actually asking every time per the agent's "Read-only" setting). The input box now shows the mode actually in effect, and `/status` notes whether the approval mode comes from the session, the agent or the default.
- Fixed: when dragging blocks in columns, blocks couldn't be dropped into a shorter column, the indicator line lingered after release, horizontal and vertical lines appeared at the same time, ⠿ couldn't drag after an image was selected, and handles of right-column blocks were out of reach. Blocks now land exactly where the indicator line is drawn, and releasing with no indicator line doesn't move anything.
- Fixed: dragging a block or file above or below a divider did nothing or landed one position off; dragging into a collapsed section made the block "disappear" on the spot, and that section now expands automatically. After selecting a block with ⠿, pasting or uploading a file inserts it after that block instead of at the end of the document.
- Fixed: after opening a note from the file tree in the left sidebar, the tree highlight, status bar word count and outline stayed on the note shown at startup; on first entering Note Space, the tree highlighted a note that wasn't actually open; closing the current editor made the highlight jump back to the start page. The sidebar chat not automatically referencing the current note in the main area is fixed as well.
- Fixed: with smooth caret on, pressing Backspace at the start of the lower of two empty lines left the caret stuck in place.
- Fixed: when selecting text near the left edge of a narrow sidebar, the selection toolbar was partly cut off.

## 2.11.3 (2026-09-21)

- **New "Creations" Space**. What you build in the Coding Space now has a home: web apps and Forsion plugins are listed here. Click to open one, or run it in a separate window, go back to the Coding Space to keep editing, rename it or move it to the trash. Work already published online carries a "Published" badge. If you don't need it, you can turn it off in "Settings → Plugins".
- **Add creations to your desktop**. Choose "Add to desktop" in Creations to put an icon on your desktop; double-click it to bring up Forsion and open that creation in its own window (installed version only). The desktop icon keeps working even if you rename or move the project folder.
- **Web creations' local data no longer resets on restart**. Previously, the preview address changed every time Forsion started, so data a creation stored in the browser (localStorage, IndexedDB) was lost. Each creation now has a fixed address, and previewing it in the Coding Space and opening it from Creations use the same data.
- **You can now build Forsion plugins in the Coding Space**. New projects get a "Forsion plugin" starting point, and plugin projects get a **Sandbox** panel in the bottom toolbar: click "Load in Forsion" to install the plugin straight from the project folder into the running Forsion, with automatic reload on save; `setup` errors, view mount errors and the plugin's own console output are collected in the panel and can be sent back to the chat with one click so Coding can keep fixing. Note that this is a "development load", not an isolated environment: the plugin runs in the real app against your real vault, with the same permissions as installed plugins; plugins that declare custom file types need to be installed before testing.
- **Coding Studio version history now uses git** (requires git on your machine). After each conversation turn, if the project has changes, Forsion saves a version automatically, named after what you said in that turn; you can also save a named version manually at any time. Before restoring an older version, the current state is saved as a backup first, so a restore can itself be undone. Without git, the "Versions" panel prompts you to install it; previously saved snapshots can still be found and restored at the bottom of the panel. If the project is already your own git repository, Forsion only shows its history and never modifies it.
- Coding now knows how to handle plugin projects: it reads the Forsion plugin development skill first and guides you to load and debug with the Sandbox panel.
- **With "Full access" selected in a team session, members no longer ask for approval every time**. Previously, team members kept the approval mode from their own settings (such as "Auto edit"), or the mode in effect when the team started working, so even after switching to Full access, members running commands or writing files still asked you for approval again and again, and file writes were often flagged as "Write outside workspace". Members now always follow the approval mode currently selected for the team session.
- **Switching the approval mode takes effect immediately**. After you switch modes in the input area, a running task follows the new mode from its next action, without waiting for the turn to end; switching in a team session applies to all members at once.
- **In a team member's sub-chat, the approval mode shown and changed is the team's**, with a title stating that "changes apply to the whole team" (previously it showed the member's own setting, which had no effect).
- **An approval mode that failed to save is now reported honestly**: for example, if the engine is temporarily unreachable, the input area falls back to the mode actually in effect and lets you know, instead of showing an unsaved mode while tools still run without approval.
- **Session settings are now saved per item**: changing thinking effort, plan mode, approval mode and so on in different windows no longer writes settings just changed elsewhere back to old values.
- **Installing GitHub-hosted plugins from the Market is more reliable**: downloads try a direct connection and several proxy mirrors in turn (mirrors first when "Use China mainland mirrors" is on), and each address has a timeout so it no longer spins forever; the install button shows connection / download progress, and failures explain the reason right in the Market along with network suggestions.
- **Action results in Settings and Feedback are now visible**: the success or failure of actions such as uninstalling a plugin / Space or rescanning plugins shows at the top of the panel instead of passing silently; "Send test notification" pops up a real notification card in the main window.
- "Reset layout", "Uninstall Space" and "Diagnose in chat" run from the Settings / Feedback windows now act on the main window (previously they only changed the Settings window itself); achievement unlock pop-ups triggered in Settings also play in the main window. Command buttons in plugin details are now offered only in the main window's ⌘K.
- **The backend no longer spawns a pile of engine processes when the engine exits during startup**. Previously, if the engine silently exited before becoming ready, the desktop would stack two restarts at once, leaving multiple orphan processes and ending up showing only "Crashed"; it now retries along a single chain, and won't relaunch the engine while quitting, clearing data or installing an update. The engine writes to the backend log which startup phase it stopped at, visible in feedback exports.
- **With Docker installed but not running, startup no longer prints two warnings with stack traces**. This check is no longer printed when the sandbox isn't using Docker; when a Docker sandbox is in use, it reports a single line with the reason it can't connect.
- Agents that share the default memory are no longer asked for approval every time as "Write outside workspace" when writing material to their own Library.
- The timeline in feedback exports now includes the reason for each approval and the mode in effect at the time, making "why is it asking me again" easier to investigate.
- In the English interface, failure reasons for cloud sync and for uninstalling Spaces / plugins no longer show the original Chinese text.
- Fixed: the line-number column of code diffs in approval cards overflowed the card and covered the "Approve" button, making it unclickable.

## 2.11.2 (2026-09-21)

- **New built-in "Image Studio"**: create an Image Studio from the main interface to generate, edit and organize images. It supports text-to-image and reference-image editing, cropping, rotating and flipping, color adjustment, layers and blending, transparent backgrounds, scene extension, and exporting the whole board. The canvas has a full context menu ("Download image" / "Download original" / "Export selection" / "Add to chat" / "Layer order" / "Lock" / "Delete"); downloaded images include your current edits, while "Download original" keeps the original file.
- **Image generation now lets you pick a rendering quality**, and sizes no longer come out wrong. The quality level (low / medium / high, with higher levels on some models) is passed all the way from the interface to the model; ratios such as 16:9 are converted using the size table each model family actually supports, so you no longer get cropped images like 1024×576. New image models from Seedream and Qwen are supported.
- **Image generation is billed per image**. When a single request asks for multiple images, pricing follows the number of images actually produced (previously only one request's worth was charged); different quality levels can have different prices. Requires server 2.3.15.
- **Early warnings when your quota is running low**. The top of the Chat View warns in three steps at 15% / 10% / 5% remaining, based on whichever of today's or this week's quota is tighter, with a separate notice when it runs out, plus "Upgrade membership" and "Use a reset card" entry points; you can dismiss the current level, and it reappears when you reach the next, tighter one. The notice disappears as soon as quota is restored. Requires server 2.3.15.
- **A dot-matrix wave animation while generating images**: the `generate_image` row in progress is no longer a plain tool audit card but a full dot-matrix wave that follows the theme colors; click it to play Snake (arrow keys / WASD / touch swipes, you can wrap through the left and right walls, click again to exit). With the system's "Reduce motion" on, it falls back to a static dot matrix. Only the running row is replaced; other tools running in parallel display as usual.
- **Changing theme / font / zoom / smooth caret / interface language in Settings now updates other windows immediately**. Settings has been a separate window since 2.11.1, and until now these changes only applied to the Settings window itself.
- **Plugin setup guides are now checklists that can actually be verified**. Previously, almost every plugin popped up a card after installation, mostly restating its instructions, and clicking "Finish setup" merely closed the card. Now only plugins that genuinely need setup before they can work show a card (for example, a countdown with no date set, calls with no server configured, or computer use without macOS permission); the card lists "what's still missing" item by item for you to fill in on the spot, and the host actually checks whether each requirement is met. Other plugins' instructions move to "How to use" on the plugin's details page, with nothing left out.
- **Databases get "Row folding"**. The table view toolbar gains "Row folding": check the fold keys (only rows with the same values in these columns fold together), and optionally choose a time column and time window (in minutes, default 30, aligned to your local clock); rows within the same window collapse into a single **summary row**: numbers are summed, columns with more than one distinct value list the values they contain and their counts, and dates show "earliest – latest"; click a summary row to expand it back into individual rows. Sorting applies to the summary values; it can be combined with property grouping (folding within groups) and has no effect in hierarchy view. It only changes presentation, not data, and the configuration is saved with the view. Plugin tables can use it too via `TableSpec.fold` (`ctx.table.caps.fold`).
- **The auto-compaction threshold for long conversations is now adjustable** (Settings → Models). With a 1M context window, the default trigger was so high that compaction almost never happened; you can now set a percentage at which compaction starts. The context progress bar updates as soon as compaction finishes, without sending another message.
- **Teams no longer say the same thing twice**. Repeated speech by a member within the same activation is blocked; a Chinese sentence ending in `。DONE` is correctly recognized as finished; and when there's nothing new, the next member is no longer woken up for nothing.
- **Diagnostic attachments in the Feedback panel can be exported to a local file**: click "Export log file" before submitting to keep a copy yourself, and attachments in the admin Feedback Center have their download button back (requires server 2.3.15).
- **Settings and Feedback panels now attach to the session you're viewing**: exporting session logs from "Advanced › UI & sessions" no longer exports the first session in the list.
- **Agent Desk supports a 3D companion avatar** (with the Live3D plugin); avatars are bound per agent with an adjustable idle pose, and the companion is captured when an agent takes a screenshot.
- **Live island on Android**: while a session is running, progress shows in the status bar / live island, and it tucks away automatically when done.
- The three command palette entries in Developer options (mobile UI preview, live activity log view, foreground window sampling) now appear in ⌘K as soon as you turn them on, without restarting the app.
- Fixed: the Node bundled in the Windows installer didn't include npm, making external engines (codex) sit idle for 30 seconds at startup.
- Fixed: the "Paste as" menu occasionally flew to the top-left corner of the window.
- Fixed: malformed requests are no longer reported as server errors (requires server 2.3.15).

## 2.11.1 (2026-09-19)

- **Cloud sync per-file limit now scales with your membership tier**: Free 5 MB, Plus 10 MB, Pro 500 MB (note body text stays at 5 MB). Large attachment uploads and downloads no longer get cut off by a fixed 2-minute timeout.
- **New sixth panel type: Floating Panel.** Settings, Market, Achievements and Feedback no longer take over the main window; on macOS / Windows they open in separate windows you can drag, resize, minimize and close, and on the web they appear as a fixed, centered floating panel. Floating and Mini Panel are both open to plugins. Auxiliary windows no longer replay the startup animation.
- **Attachments can be copied straight out**: select an image or attachment in a note and copy it, then paste it into external chats, documents and folders (on macOS both the native image and the file are written). Images and attachments stay rendered when the cursor passes over them, and the source only opens when you hover `</>`; image dragging, "Move to new column" and resize handles are fixed as well; the outline relationship graph no longer resets its layout on regular saves or cloud sync.
- **Editor save fixes**: strikethrough turning into literal `~~` after a while, the second marker failing when italic sits right next to bold, and `[[links]]` after a code block in a list being saved as broken `\[\[` links are all fixed. Chinese punctuation directly next to `**` / `*` / `~~` is now parsed with CJK-friendly rules (e.g. a bold label ending in a full-width colon, followed immediately by more text, now bolds correctly), consistently in the editor and chat bubbles.
- **Search, tags and wikilinks now read the decoded body text**: character references no longer make search miss words, and a multi-character Chinese tag is no longer cut down to its first character.
- **Agent details reorganized**: "Growth" combines memory and evolution, there is a separate "Schedule" tab, and built-in skills are collapsed by default; a new "Evolution" tab shows working notes, candidates awaiting review and nomination reminders, and skills you created yourself carry a "Self-built" badge. TEAM supports image avatars, and names and bios are edited in place in the details header.
- **Agents take better care of themselves**: after upgrading, self-evolution auto mode, Dream automatic memory consolidation, Muse and Historian are on by default (if you turn them off later, that choice is kept); changes to an agent's name or bio take effect on the next turn.
- **Thinking effort now defaults to "Medium" across the board** (Arioso / Aria presets, the chat default and Muse's background cycle); Muse's default token budget goes from 100k to 1M.
- **Fixed: Muse's schedule was always empty**: the original Muse instructions written at install time by older versions are upgraded once, so Muse can schedule tasks normally.
- **Grok Build (xAI subscription login) compatibility**: requests now go through Grok Build's CLI proxy and headers, and old credentials are migrated automatically.

## 2.11.0 (2026-09-17)

- **The session sidebar gets a new "Orbits" view.** Direct chats with an agent, external engines, teams and projects share one list sorted by latest message time, and the ones you use often can be pinned with right-click "Pin to top". The old sidebar is renamed "Sessions (legacy)", and you can switch back at any time.
- **Teams can now work in parallel.** Pick two or more agents above the input box to enter team mode, or set up a long-term team. Members start working at the same time, each in their own sub-session, while the team session only coordinates; Team Desk shows what each member is doing and lets you open the details. Members who say they're done stop speaking, and the session wraps up only once everyone is done; when a member needs approval, the request goes straight to the main chat, and public outputs sync back to the main session.
- **In a direct chat you can @ a project to dispatch a task**: the agent opens a new session in that project to do it.
- **New Agents Space**: view agent and team details and assign members to teams; sub-sessions can be viewed in full in the side panel.
- **Built-in personas are now Arioso, Aria, Recita, Coding and Muse**, and the old built-in agent roster entry is removed.
- **Realtime voice supports hands-free conversation**: pause after you finish speaking and it sends automatically, no button needed; the call continues when you switch to another view and hangs up when you open another existing session. If sending fails, what you said goes back into the input box.
- **Context compaction for long conversations is rebuilt**: the compaction point is saved, so reopening a session no longer compacts again; compaction kicks in early when nearing the limit, and when the context overflows it compacts automatically and retries. Prompt cache hit rates are higher too, so you use fewer tokens.
- **This turn's stats appear while waiting for a reply**: elapsed time, token count and thinking time; the blinking cursor at the end of streaming output is gone.
- **Feedback panel upgraded**: open it by typing `/feedback` or clicking the feedback icon at the bottom of the Ribbon; choose a feedback type and optionally attach diagnostics (version, UI state, errors, runtime timeline and usage) and the current session's contents.
- **Prevent sleep while sessions are running** (Windows / macOS, off by default): once enabled in "Settings → General", your computer won't go to sleep from inactivity while a session is running, and returns to normal once everything finishes.
- Home wallpapers add a Hack2Gate poster.
- **Open file tabs follow renames and deletions**: after you rename, move or delete a file in the tree, open PDF, image, whiteboard, database, plugin file and dashboard tabs follow it to the new path or close automatically, including tabs collapsed in the sidebar and in other windows; tabs for attachments deleted along with a note, or files deleted along with a reference block, close too.
- **Dashboard fixes**: no more endless loading skeleton after a rename or delete, icons no longer vanish en masse after the file structure changes, and multi-block column dragging is supported; dashboard tabs also support back / forward, appear in Recent and are highlighted in the tree.
- Switching to another Space and back no longer loses the file view; when focus leaves the main area, the current main-area tab is still identified correctly.
- **Cloud sync guards against accidental deletion**: a large burst of deletions in a short time is paused first and only synced after you confirm (requires server 2.3.12). Fixed: per-item sync silently disappearing after upgrading to 2.9.9; the same account now reconnects to its original sync automatically.
- When you have Tangu merge sync conflict copies, changes from both sides are kept; canvases and tables are not merged automatically.
- Multiple windows or processes changing settings at the same time no longer overwrite each other; the external MCP server no longer hangs on startup.
- Muse's token budget is counted by billed usage, excluding cache hits; background calls no longer refresh the current session's context progress bar.
- **Mobile**: creating whiteboards and dashboards in a local vault and pasting images or files in the editor work again; files and feature views opened in the single-column layout are recorded in back history and Recent.
- **Line breaks in the Inbox are finally line breaks.** A single line break in server broadcasts and agent messages used to be merged into the same line (standard Markdown semantics); messages now display line by line, like a letter. Blank lines still separate paragraphs.
- **The Inbox supports images.** Illustrations in the body of Forsion broadcasts now display directly.
- **Android now gets update notifications.** It checks for a new version at launch and shows an "Update" page when one is available, and "Download update" fetches the installer directly from an address reachable in mainland China; previously Android had no update prompt at all, and "Check for updates" in settings only opened the website.

## 2.10.4 (2026-09-11)

- **Muse's to-do suggestions can be handled right in the Inbox.** Every to-do Muse proposes comes with a task card: "Let Muse do it" approves it to act right away (operations beyond its permissions still send you an approval request), or you can choose "Run in new session" or "Ignore". The outcome syncs back to Muse's to-do list, and handled cards no longer show buttons.
- **Agent messages in the Inbox are easier to read.** Messages are laid out as documents with the conclusion first; items that need follow-up come with a task card you can click to continue in a new session. When the body is too long, the agent is asked to shorten it, so endings no longer get cut off.
- **Context windows can be set per model.** In "Settings → Models → Groups & display" you can set a context window for each model, or leave it blank for auto-detection. The default window for unknown models rises from 128K to 272K; if the real limit is smaller, it shrinks automatically after the first overflow. Context windows set for models in the admin console now take effect correctly too (requires server 2.3.10).
- **Word documents can be read without LibreOffice.** When reading a .docx fails, it falls back to plain-text reading (no pagination, formulas shown as text) instead of throwing an error.
- **Fixed: Coding Studio not seeing file changes on Windows.** Creating, modifying or deleting files in the project directory now updates the file tree in real time.
- Fixed: an occasional "Missing parameter" error with no UI response when an agent adjusts the interface.

## 2.10.3 (2026-09-11)

- **Fixed: long-term memory unusable on Windows.** Since 2.10.0, Windows users opening the memory panel saw "Failed to load memory: EPERM: operation not permitted, fsync", and long-term memory couldn't be read in conversations. It recovers automatically on first use after updating, and existing memories are not lost.
- **Fixed: writing to an exited process could crash the local engine.** When an agent writes to a background process or browser task that has just exited or closed its input, it no longer raises an uncaught error.

## 2.10.2 (2026-09-11)

- **Inbox redesigned.** The left column is now a unified list you can view by All, Unread, Sender and Archived, and a right-click marks messages as read, archives or deletes them; message bodies render as read-only Amadeus pages, and approval requests and task suggestions from agents can be approved, rejected or handed to a new session right in the message.
- **System rewards support claim conditions.** System messages with rewards can require a minimum client version or membership tier; if you don't meet them you can still read the message as usual, the claim button shows which condition is missing, and you can still claim after upgrading or subscribing.
- **Muse becomes a proactive agent.** Three new permission levels, "Ask me", "Approve for me" and "Full access": out-of-scope actions can queue for your approval, be approved once by the default agent on your behalf, or run directly. Muse wakes up on heartbeats, schedules and rules, and its output goes to the Inbox. Task cards in chats let you run here, open a new session, hand off to Muse to track, or ignore.
- **Muse can build its own Space.** Like a plugin developer, Muse writes its own Space and refines it cycle by cycle, reloading automatically when the content updates; until it's ready, its Library files are shown, with Markdown rendered read-only by Amadeus.
- **Muse settings reorganized.** They're split into four groups: Basics, Cadence, Notifications and Budget; the heartbeat interval is now set in minutes, check frequency adjusts automatically with the heartbeat, and the actual number of runs is still capped by the budget.
- **The model picker is grouped by source.** Models are split into two tiers, "Forsion Cloud" and "Local"; cloud groups, ordering, labels and cost multipliers are maintained centrally by admins, while local models can be custom-grouped and shown / hidden one by one or in bulk from search results, with preferences saved only on the current device.
- **Model settings reorganized by purpose.** "Models" now has five pages: Default models, Groups & display, Providers, Web search and Voice; provider account login, API connections and model fetching all live under "Providers".
- **Databases add grouping and auto-fit column widths.** Group by text, single-select, multi-select, checkbox, number or date properties, with groups that can be collapsed, sorted or hidden; column widths fit the header and main content by default, so secondary content like emails and descriptions doesn't widen the whole column. Turn it off to keep resizing manually; settings are saved per view.
- **Temporary secondary Views are 20% wider by default.** New forms and detail pages no longer squeeze into the regular sidebar width; existing sidebar sizes and manually dragged widths still take precedence.
- **Faster web lookups.** When Tangu looks up real-time information it prefers web search, opening the browser only when search fails or a page needs to be operated; failed browser page snapshots are reported explicitly instead of returning empty results that lead to repeated searches.
- Fixed the frosted-glass effect on overlays such as submenus and the command palette in the Genesis Glass theme, and re-tiered menu and input box transparency; fixed the smooth cursor lagging behind text during continuous typing.

## 2.10.1 (2026-09-10)

- **Stopping a task now waits for it to actually exit.** Stopping no longer just clears the UI while the task keeps running in the background; if the exit hasn't been confirmed, the running state is kept and you can retry, and late events from the old task won't pollute the next one.
- **"Interject now" no longer cancels and restarts the original task.** Interjecting only interrupts the model reply being generated; completed tool operations, queued images and the current task are all kept and continue at a safe boundary.
- **Long conversations and image context are more stable.** Images are no longer mis-counted in tokens by their Base64 text size; measured usage, new content after compaction and tool results are continuously counted toward the budget, avoiding repeated useless compaction or silently dropped original attachments.
- **Tool call evidence is preserved when restoring history.** Reopening a session restores tool calls and their results in pairs, with missing results clearly marked as unknown instead of old actions being assumed successful or accidentally redone; tool loading hints also distinguish "Available", "Just loaded" and "Currently unavailable".
- **Built-in Tangu Computer Use upgraded to 0.5.4.** Windows / Linux guidance now starts from window discovery instead of requiring a launch tool that only macOS supports; builds on all three platforms verify the bundled tools and the prompt contract.

## 2.10.0 (2026-09-10)

- **Agent memory system upgraded.** A new memory panel and management API let you view, record, organize and clean up long-term memory; session recall is isolated per agent, and candidate screening, Dream consolidation and benchmarks improve recall quality.
- **Safer, more controllable local execution.** New Host Sandbox settings and path protection, plus unified cancellation and timeout behavior for approvals, file search, command execution, Hooks and the Docker lifecycle; long tasks keep reporting progress, and stopping no longer leaves background processes behind.
- **First-run onboarding and settings redesigned.** Settings are regrouped by purpose, making models, Channels, Hooks, notifications, shortcuts, Spaces and theme configuration easier to find; first-run setup and sync use a new step-by-step onboarding with an appearance preview.
- **Moving and syncing notes is more reliable.** File / folder moves wait for data to be written to disk and guard against race conditions, and cloud renames, refreshes and bulk deletions no longer bring old content back; sharing, account switching and folder publishing now fully recover from errors.
- **Fixed Enter behavior when editing headings.** Pressing Enter in the middle of heading text keeps the first half as the heading and turns the second half into body text; headings no longer carry over to the next line the way bullets or lists do.
- **New shortcut for switching panel tabs.** `Ctrl+Tab` cycles tabs only within the currently focused panel group and `Shift+Ctrl+Tab` goes in reverse, without affecting other panel groups.
- **Interface zoom reset to default.** The first launch after installing or upgrading to this version returns to the current platform's default scale; any zoom you set yourself afterwards is still saved.
- Improved Amadeus structured source editing, canvas cursor and menu positioning; enhanced model waiting states and timeout diagnostics so "Waiting for first frame" and actual progress are easier to tell apart.
- Refined installer dependency filtering, Windows update progress and native helper verification for the built-in Tangu Computer Use, reducing missing dependencies and signature verification failures after install.

## 2.9.9 (2026-09-08)

- **Built-in Tangu Computer Use 0.5.1.** The computer-use plugin is ready to use right after install and upgrades along with the app; window detection and screenshots are updated, and native helpers for Windows / Linux are added.
- **New device permissions onboarding.** Permission status is visible in first-run setup and in "Settings → System → Device permissions"; when granting access on macOS, instructions and the name of the app to authorize appear next to System Settings. You can set it up later and come back anytime.
- **Add and switch between multiple accounts.** Sync registration, cloud mirror, memory and cloud layout are isolated per account; notes, tables and whiteboards are saved before switching, and if saving fails the current state is kept.
- **Stronger deletion protection for note sync.** Bulk deletions wait for confirmation first, and the pending state survives restarts; fixed blank files after switching between local / cloud, old files coming back after renames, and draft saving issues.
- Fixed cloud path mapping when sharing local notes. Public share pages now use the read-only note editor, with support for canvases, columns and embedded content.
- Fixed the installed app not finding an installed ffmpeg / ffprobe; speech recognition now suggests conversion when it gets a non-WAV file. Sub-agents run at most 24 turns and keep troubleshooting clues when they hit the cap.
- Added the GPT-6 Astra model catalog entry and thinking effort support; local Chat can pick Provider models directly.
- Conversations show "Sending context", "Waiting for model first frame" and the number of seconds waited, so you can tell which step a task has reached.
- Improved the welcome area, engine / agent pickers and zoom spacing in narrow panes and short windows; the copy, edit and rewind buttons on user messages moved below the bubble. Channel workspaces show up as soon as they connect.
- Without a manually chosen preference, all platforms now default to Work; Chat uses the default agent at creation time, and the empty state keeps only model selection.
- Appearance settings add 80% / 100% / 120% interface size presets. Notes support fuller date suggestions and keep headings that start with a number; long notes and plugins can use a unified floating table of contents.
- The mobile About page adds the app filing number, privacy policy and terms of service entries.

## 2.9.8 (2026-09-08)

- **Coding Studio rebuilt.** It now starts from a "Project brief": six editable templates (AI assistant / Data dashboard / Personal website / Interactive explainer / Image Studio / Research assistant) help you spell out what you want. Fill in the goal, audience and constraints that must be kept, and creating the project makes a new local directory, writes the full brief to `FORSION_BRIEF.md` and puts a short request into the chat draft on the left — **the model is only called once you confirm and send**. You can also use "Open local folder" to bring in an existing project; importing only opens the directory and never rewrites the files in it.
- **The workspace shows only chat and preview by default**, leaving the space to the app you're building. Brief, versions, acceptance checks, files and terminal move into the bottom toolbar, and preview settings move next to the address bar. Each tool can switch between left / bottom / right and remembers the position you picked for it in the current project; press Esc to close it when it has focus, and unsaved input survives moving or reopening it.
- **The chat sidebar adds Chat / Work modes** (the pill to the right of the new chat row). Chat lists only sessions that aren't in a project, good for quick Q&A; Work lists all projects. **Desktop defaults to Work, while web and mobile default to Chat**; once you pick one manually, it's remembered.
- **The mini window can now include a Space panel** (enable it when needed) and can follow the foreground cursor.
- **Fixed: Ctrl-C on background processes sometimes failed to stop them** (most noticeable on Linux, and more likely the busier the machine). An interrupt signal sent in the instant right after a process starts would miss, so the command looked like it was still running and nothing could stop it. The signal is now sent a second time; in testing, "4 out of 20 attempts wouldn't stop" became every attempt stopping.
- Polished a batch of Coding Studio animations and panel details; added a connectivity self-check tool for the realtime call pipeline (for development).

## 2.9.7 (2026-09-06)

- **Android build re-released** (2.9.4 through 2.9.6 all failed to ship it). This time the problem was the packaging itself: the embedded browser component used since 2.9.4 to "open device pages inside the app" requires **Android 8.0 or later**, while the project still targeted 6.0, so the manifest merge failed outright.
- ⚠️ **As a result, the Android app now requires Android 8.0 or later** (previously 6.0). Devices on Android 6.x / 7.x can't install the new version; older versions already installed are unaffected.
- **No changes to the app itself**; desktop users (macOS / Windows / Linux) already on 2.9.4 – 2.9.6 don't need to update.

## 2.9.6 (2026-09-06)

- **Android build re-released** (neither 2.9.4 nor 2.9.5 shipped it). The mobile checks in the packaging pipeline exposed three cases of their **own** aging at once: they detected crashes by the error boundary's title text (which matched changelog text in the newly added "What's New"), they didn't skip first-run onboarding (its full-screen overlay swallowed every click that followed), and they looked up Space tabs by UI text (this release renames Amadeus to Note, and in the English UI it never matched anyway). All three now rely on stable identifiers. **No changes to the app itself**; desktop users (macOS / Windows / Linux) already on 2.9.4 / 2.9.5 don't need to update.

## 2.9.5 (2026-09-06)

- **Fixed: the Android build didn't ship with 2.9.4**. The "boot smoke" check in the packaging pipeline detected crashes by the error boundary's **title text**, and the "What's New" page added in 2.9.4 renders the entire changelog — which happens to contain the very words earlier versions quoted, so the check mistook the changelog for a crash and the APK got stuck in the pipeline. The app itself was fine: the check now looks at the error boundary node itself.
- Content is identical to 2.9.4. **Desktop users (macOS / Windows / Linux) already on 2.9.4 don't need to update**.

## 2.9.4 (2026-09-06)

This release promotes **find in page** from an editor-only feature to the shell, gives Amadeus a **built-in user manual**, and lets **Tangu actually change interface settings**; the desktop capabilities needed by the call (callroom) plugin are enabled as well.

**Find and manual**

- **Cmd/Ctrl+F now works everywhere**: no longer limited to the note editor — any View, card or canvas can open the find bar, with previous / next / match count as before
- **Built-in user manual**: a 19-chapter bilingual (Chinese and English) manual ships with the app and reads like a note inside it (search "Manual" in the command palette), covering notes, canvas, databases, dashboards, plugins and agents

**Agents can now change the interface**

- Tangu can now **actually change Forsion's settings** (theme, language, layout and the like) instead of only telling you "where to click"; behavior is consistent across all three platforms (desktop / Web / mobile)
- First-run onboarding now covers Web and mobile, with steps trimmed automatically to what the host supports

**Temporary Extend View**

- Secondary content in panels (forms, details, logs and the like) now joins the tab group as a **temporary View** instead of each panel rolling its own overlay; when opened in the left or right sidebar it comes with its own title and close button
- The 17 data tables in the admin panel render as **native databases** on desktop: click headers to sort, filter / hide columns / search, drag to resize columns — and refreshing data doesn't wipe that view state

**Editor**

- Fixed: **blank lines created with Enter disappeared after switching away and back**; pressing Enter did nothing when the cursor sat before an ordered-list number
- Fixed: **copying canvas cards across files lost formatting** (they pasted as plain text)
- Fixed: switching notes within the same tab **didn't bring you back to where you left off reading**
- The `@` panel in notes supports **keyword shortcuts**: type words like "remind" to get dates and reminder items directly

**Interface**

- Space names drop their internal codenames: **Tangu → Agent, Amadeus → Note**
- Unified selected / hover backgrounds in submenus (Amadeus menus barely showed the selection, while shell menus were too faint)
- Fixed: an empty sidebar showed **two unclickable "Collapse" buttons** at the top
- Alignment between the bottom panel and the right sidebar no longer depends on the order in which they were opened or closed

**Mobile**

- Settings changes **now actually save** (previously they silently didn't)
- Device pages open in an in-app WebView instead of bouncing out to the system browser

## 2.9.3 (2026-09-03)

This release fills in **the other half of database relations** — reverse, multi-value, forms and Gantt — plus export, people, attachments and display formats. Starting with this release, the interface language is **chosen automatically from your system language and region** instead of always defaulting to Chinese.

**Databases: the second tier of relations and views**

- **True two-way relations**: a relation is stored only once, and the other side is an **editable projected column** — add or remove links on either end and the other end updates instantly, with no more maintaining two tables by hand
- **Relations can be multi-select** (one cell links to multiple rows); **reverse rollups** follow a relation to pull values back from the other side, with count / sum / average / concatenate
- Relation chips **can show any column from the other side** (not just the row title); **candidates can be filtered by conditions**; deleting a row **cleans up relations pointing to it**, so you're no longer left with a pile of "unlinked" entries
- **Form view**: turns a table into a fill-in form with conditionally shown fields; submitting adds a new row
- **Gantt view**: lays rows out as time bars by start / end date (read-only in this release)
- **Table hierarchy tree**: pick a "parent row" relation column and rows fold into an indented hierarchy; filtering and search work as usual, and a search that misses the parent row won't flatten the whole tree
- **Drag headers to reorder columns**; column order and widths are **remembered per view**, so switching views doesn't make them overwrite each other
- New column types: **Person** (suggestions come from names used across the whole vault) and **Auto number** (with an optional prefix like `PC-`); **attachment cells can hold multiple files**; **number columns support decimal places and unit prefixes / suffixes** (display only — editing shows the raw number)
- **Created time / Modified time** stamp columns (modified time only changes when the content actually changes)
- **Group by date column** (by day / by month)
- **Export CSV**: what you see is what you get — only the columns and rows visible in the current view are exported
- Fixed: when a table overflowed horizontally, the column boundaries of the header / data rows / footer were misaligned

**Automation**

- Actions can **read and write databases** directly, including writing to the projected column of a two-way relation
- Changes a rule writes itself **no longer re-trigger that rule**; when a backlog can't be drained, the rule is automatically disabled at the limit with a notice instead of spinning idle

**Canvas**

- When a card is selected, **unrelated cards and hierarchy lines fade into the background**, so the full lineage of a branch is clear at a glance
- Touch: **dragging with one finger on an unselected card pans the canvas** (it only drags the card once selected), so you no longer need to tap empty space first

**Interface language**

- The initial language is decided in this order: **your manual choice → system language → region → system language**. Installed on an English system it defaults to English, while users in China still get Chinese; once you switch manually, your choice sticks for good
- Fixed a batch of "**switched the language but it's still Chinese**" spots: default names for new notes / dashboards / whiteboards / databases are no longer hard-coded Chinese file names, and command names in the command palette follow the language too

**Other**

- The sub-item list at the top of the workspace is now a dropdown menu
- Plugins can mount native dashboards directly, **no longer requiring a vault to be opened first**

## 2.9.2 (2026-09-01)

The stars of this release are **databases** and **time in notes**: the former gains formulas and cross-table relations, while the latter truly connects Calendar / to-dos and note text in both directions. Canvas, dashboards and Home each get a round of polish too.

**Databases on par with the first tier of Notion / Feishu**

- **Formula columns**: reference other columns with `{column name}`, use arithmetic / comparison / logical operators, plus 20+ functions such as if / round / len / concat / contains / days / today. Empty cells count as 0 (or as an empty string when concatenating), formulas can reference other formulas, and circular references show a cycle marker instead of turning the whole column red
- **Relation + Rollup**: a new "Relation" column points to a row in another .db (showing that row's title; click ↗ to jump there), and a "Rollup" column follows the relation to pull in the other table's columns, with count / sum / average / concatenate
- **Filters support "any match"**, **sorting supports multiple columns in order** (headers show levels like ↑1 ↓2), and **table view can be grouped by a single-select column**, with counts in group headers, collapsible groups, and new rows in a group automatically taking that group's value
- **Attachment columns**: upload files straight into cells; images show thumbnails and everything else opens in the system app; gallery view uses the first image attachment as the card cover
- **Automation can now work with databases**: the "when table contents change" trigger and "add / update row automatically" actions the engine already supported can now be configured visually in the Automation builder, and values can use `{{row.column name}}` to reference the triggering row

**`@` time marks in notes = editable projections**

- For to-dos / events in notes with an `@` time mark, **dragging to reschedule in Calendar writes back to the note text**, and **checking them off in the to-do view also writes back** to that line's `[x]`. Lines are located by content rather than line number; if nothing matches, it would rather change nothing than edit the wrong line
- To-dos / events are now **explicitly opted in**: only `- [ ]` items with an `@` mark appear in Calendar and the to-do view, rather than "every checkbox in a note counts as a to-do"

**Canvas and dashboards**

- Selecting a card **overlays its full hierarchy of relationship lines**, so you can trace a branch's full lineage
- **Creating a card inside a card = child card**; in document mode cards can be dragged as a whole branch (Shift-drag takes the entire branch along), plus row-level handles and a card grab button
- Once the canvas is zoomed out past a certain level, card bodies automatically switch to **title summaries**; the threshold is adjustable in Settings, or you can turn it off entirely
- A built-in **canvas tutorial** note
- Grid dashboards: card sizes can be dragged freely, **charts are promoted to a type of database view** (alongside table / board / gallery), and a new "manual row" lets you place cards freely within a row and leave gaps

**Home and shell**

- Home gains a **standalone Space front area**; time is no longer shown in the stash layer; on mobile the wallpaper extends behind the top capsule bar
- The ribbon command area is slimmed down: the Quick find / Language / Feedback icons are removed (the features are still in the command palette)
- **Market and Achievements are now in the command palette**, and achievement toasts are clickable to jump straight there

**Fixes**

- **Local voice input models can finally be downloaded in mainland China**: previously the download URL was picked one-of-two based solely on the "Network environment" setting, and the default went straight to Hugging Face, so mainland networks always got stuck on a red `fetch failed` — even with a proxy, because the channel used for model downloads couldn't see the system proxy. Now both the official source and the mirror are tried (the order still follows your network environment setting), moving on to the next if one can't connect; a stalled connection is abandoned after 15 seconds for the next source, partial files are cleaned up, and large models that were already downloaded aren't downloaded again. If nothing works, you get a plain-language message that spells out which URLs were tried and what to do next, instead of a raw English error
- **Typing in an embedded database no longer turns the whole block into source**: previously, pressing Delete in the formula box of the column menu reverted the entire table to the raw `![[table.db]]` text — keystrokes inside the embed leaked into the outer editor. Search boxes, cells and plugin forms had the same problem and are fixed too
- **With "Smooth caret" on, input boxes inside embeds show a cursor again** (previously no cursor was visible in search or formula boxes)
- Note icons didn't show in the workspace and tab bar

## 2.9.1 (2026-08-30)

The first batch of fixes after 2.9.0 — all three come from real-world use.

- **Home no longer scrolls**: the wallpaper layer always carried a slight zoom to hide seams, so the main area had a nearly full-length scrollbar along both the right and bottom edges, and the interface could be dragged slightly out of place. Home is now a fixed stage; when the window gets shorter, the title and spacing shrink on their own instead of making you scroll
- **You can get into the stash layer and back out**: after right-clicking empty space to enter "All Spaces", right-click empty space again to go back the way you came; when a stash folder is open on top of the stash layer, going back one level returns to the stash layer instead of jumping straight to Home
- **Theme color and background color are chosen separately in first-run onboarding**: both rows of swatches are there, with the same meaning as in "Settings → Appearance"; the background defaults to "Classic", and picking a theme color no longer tints the background along with it

## 2.9.0 (2026-08-30)

This release rethinks "what you see first when you open Forsion": a real Home, a bottom panel on equal footing with the left and right sidebars, and a to-do list that finally recognizes checkboxes in notes. On the notes side, media, web pages and precise citations are filled in.

**All-new Home**

- After launch you land on **Home** instead of the last Space you used. Home has a dock (a projection of the upper ribbon area, sharing the same data as stash folders), quick entries and recent items; right-click empty space to jump straight to the secondary stash layer
- Three wallpaper sources: the **Bing daily image**, a custom image, or four Forsion graphic presets that change color with the theme (rings / topography / weave / horizon). Focus blur and vignette are adjustable
- Home itself is a **built-in plugin** — if you don't like it, turn it off on the Plugins page

**Bottom panel**

- A **fourth position** alongside the left and right sidebars: it uses the same Dockview, is anchored below the main area without spanning the sidebars, and toggles with `⌘/Ctrl + J`
- The Tangu Space comes with a **terminal** at the bottom, collapsed by default
- Four long-standing issues fixed along the way: expanding was clamped by the minimum size so adjacent areas flickered, fade-in replayed when views remounted, **scroll position reset to zero on layout changes** (the cause of "Calendar dates mysteriously jumping back to early April"), and rapid clicking threw errors

**To-dos**

- To-dos no longer only recognize database rows — **`- [ ]` checkboxes in notes now count too**, and those with dates are scheduled automatically
- The time window is now split into buckets: **Overdue / Today / Tomorrow / This week / Later / Unscheduled**; empty buckets are hidden, and Overdue is always expanded and pinned to the top
- First-run Calendar sample data is now generated relative to today, so it won't turn into a row of "53 days overdue" a few weeks later
- Calendar and to-dos have also been migrated entirely to built-in plugins

**Notes · media and citations**

- Audio and video support **time anchors**: `![[clip.mp4#t=90]]` starts playback at 1:30; files in the vault are streamed, and files outside the vault can be opened too
- Web pages can be **embedded** (frozen by default, click to activate); bare links always render as bookmark cards — write `![[url]]` if you want a player, and pasting offers a "Paste as" choice; set embed width with `|400`
- **Precise citation chips** are now a complete set: PDF page `#page=3`, code line `#L42`, note heading `#Section`, block anchor `#^id`, media time `#t=`, plus web quotes (located via Chromium's native text fragments). Click one to jump straight to that spot with a brief highlight

**Notes · images and PDF**

- Images: **click to select, double-click to view full size, `</>` to view source**; drag corners to resize, with the width written into the alt text. Pasted `![](path)` images now behave the same as the `![[…]]` form
- **PDF annotations**: highlight geometry reworked, and quotes can be traced back to the original text; PDFs outside the vault open read-only
- Spaces in attachment names are no longer permanently baked into links

**Canvas and dashboards**

- Canvas and dashboards now share a **common core**: zoom, pan, gestures and the minimap run on one codebase, so behavior no longer drifts between the two
- Dashboards switch to a **structured grid**: cards have size tiers and can be reordered, with remaining space arranged automatically; locked = finished page, unlocked = layout mode

**Appearance**

- **UI font presets**: four built-in options (including a Chinese fallback stack), with body and monospace fonts chosen separately
- The appearance step in first-run onboarding now uses the same **live preview** as the Settings page, so you're not picking a skin blind; choosing a theme color no longer changes the background color as a side effect
- Added instrumentation for the shadow contract of the two-axis color system, making layering more stable in dark mode

**Plugins**

- Plugins now have **their own icons** (on Market cards, the Plugins page and Space buttons); the Market supports uninstalling
- Plugins can read session context usage via `ctx.tangu`; the `amadeus-asset:` protocol is allowed for fetch (note for plugin authors: this requires a host **≥ 2.9.0**)

**Tangu and engine**

- Supports connecting the **DSH** external engine
- **Automatic context window detection**: learns the real limit from upstream "too long" rejection errors and remembers it, instead of relying only on a hand-maintained table
- New tools: `view_video` (watch videos) and `document_pages` (read documents by page)
- Hosted models can be individually marked as "no image support", and images are then automatically routed to the vision helper model
- Fixed: WeChat iLink sessions no longer silently drop after they expire

**Device connectivity · other**

- Forsion Unit adds a **P2P direct fast path**, so devices on the same LAN no longer relay through the server
- Notes / files in the sidebar can be **dragged into other apps**; drag and drop within the tree to organize
- The OS file drop zone for chat now covers the whole view, so you don't have to aim precisely at the input box
- New foreground window sampling seam (off by default, behind two switches) for plugins that need it

**Fixes**

- **Interface pushed out of place by programmatic scrolling**: some navigations would shove the whole window up by a chunk, and `overflow: hidden` couldn't stop it. It now snaps back when this is detected
- Model request timeouts now scale with the request body size, so large attachments are no longer cut off at a fixed 30 seconds; failures retry a bounded number of times
- Older local SQLite stores never got the new columns (column backfill was inconsistent across dialects), leaving data missing after upgrading

> The Android APK is published with the same build (see the Release assets). The cloud worker and server are deployed separately,
> so engine-side changes have to wait for their respective release train.

## 2.8.1 (2026-08-22)

The 2.8.0 canvas had barely landed when a pile of real-world reports came in; this release is mostly about closing the gap to "how it should feel in use".

**Canvas**

- **Double-clicking a card = enter editing + center and zoom, both at once**, with the cursor landing on the character you clicked. In Settings → Notes you can keep just the editing, without the zoom
- **Parent cards now really enclose their child cards**: in document mode, cards with parent-child relationships are nested by hierarchy, with frames drawn down to the second level (deeper levels are only indented)
- `</>`, checkboxes and embed buttons inside cards **are now clickable** (previously clicking them did nothing)
- Cards repel each other when released instead of piling up; the minimap can be clicked to navigate
- Connections, multi-select and subtree tidying got an upgrade; drag a card onto another card's edge to attach it — left / right edge = child card, top / bottom edge = sibling
- **Pasting and dropping into the canvas are complete**: OS files, note / file references from the sidebar, and text from other apps all create a card at the drop point, whether it lands on empty space or on top of a card; copying and pasting a whole card keeps its formatting and gets a new anchor; cut cards no longer ask whether to delete the file on disk
- Headings inside cards can be collapsed; copied body text includes its anchor

**Note editing**

- Structural source in document mode can be edited character by character; heading `#` marks stay visible and change level in real time, and cursor behavior across list rendering and structural prefixes has been smoothed out throughout
- Smooth caret is back, and the block highlight rhythm has been retuned
- The graph view, backlinks and the status bar backlink count **fully recognize v4** (previously they all failed on notes in the new format); after deleting / moving a note, tabs no longer hold on to a dead path
- Templates and "Today's journal" are wired into v4 routing

**⌘P quick switcher**

- Added a category bar: All / Notes / Files / Sessions, switched with `←` `→`; fuzzy search is fixed as well

**Chat**

- **Tangu Sketch**: diagrams the AI sketches on the fly are no longer a card — they blend into the message background with faint strokes on a transparent canvas, interleaved according to their semantic position in the message
- Running states converge into a narrow beam of light that sweeps once and disappears (unified across tool calls, Pin Summary and "Thinking"); with "Reduce motion" on, it falls back to static text
- **Web Q&A is noticeably faster**: English-only queries now use a global search source (previously the Chinese source returned "successful garbage" for foreign entities, forcing fallbacks all the way down to the browser); oversized page snapshots are now written to disk and read on demand; the system prompt includes today's date, so the model no longer makes up a year and spends another round searching

**Plugins**

- 20260821 batch: 4 new plugins + 3 upgrades; Bluebird Folder 1.7.0 supports clipping music and Xiaohongshu (RedNote) image posts, and "Open note" no longer hands off to the system text editor

**Mobile**

- On Android you can turn a Space into a **home screen shortcut** that opens it directly
- The left and right drawers now follow your finger: intermediate states, snapping by position or fling velocity, and no bounce-back on release
- Added the v4 canvas entry point (fixing "the whole bottom bar disappears for v4 notes on phones" along the way)

**Account and settings**

- The **"Forgot password" link** on the sign-in page has been moved into view (the feature was always there, just hidden inside the password tab)
- Genesis first-run onboarding and the settings control center are redesigned, and the remaining options are simplified across the board
- After signing in with an xAI subscription, grok models now show up in Settings; image / video generation models no longer get mixed into the chat model picker; a waiting hint is shown during subscription sign-in
- **Fixed: user avatars disappearing from time to time** — any hiccup in the cloud whoami call would wipe the local profile

**Cloud**

- **Fixed: the "Files" panel in the cloud workspace was always empty**: the files the agent wrote were all there, but the panel left out a parameter when querying by project, so the server read a different, empty tree. Listing, preview, download and delete all work again
- In cloud sessions without a Python runtime, the AI no longer keeps announcing "running the script now" while spinning idle; it produces text output instead and explains the environment's limits
- Agents support **project-level instruction files**; external engines can also serve as sub-agent backends

> The Android APK is published with the same build (see the Release assets); the cloud worker image ships on a different train, so engine-side changes wait for the worker to be rebuilt.

## 2.8.0 (2026-08-19)

**Notes now have a canvas mode.** Click the two-segment pill in the top bar and the same note turns from a document into a whiteboard:

- Body text is laid out on the canvas as cards: drag, zoom, double-click empty space to create a new card; Tab / Enter / the ⊕ on a card's side all keep creating more
- **Mind-map-style connections**: drag a card onto another card's edge to link them — left/right edge = child card, top/bottom edge = sibling, and it slots into line automatically when you let go; relationship lines can be selected and deleted, and the toolbar arrow can set parent/child directly
- Whiteboard elements: rectangle / ellipse / text / Frame / freehand pen, resize by dragging the corners, with marquee selection, a context menu and connectors all included
- **Still the same .md file** — no new file type; in document mode it's a regular note, you can switch back and forth anytime, and undo shares a single timeline
- ⚠️ Canvas notes use a new on-disk marker, so **please update the mobile app to 2.8.0 as well**, otherwise older versions will show stray comment lines in the body

**Review AI plans before approving them**: plan cards have three states — Approve / Edit and approve / Reject. Tweak a couple of lines and let it through instead of starting over

**Write your own approval rules**: besides Read-only / Auto-edit / Full auto, there's a new "Custom" mode where you write rules by tool and path; every approval prompt now explains **why it's asking you this time** (one of your rules matched, or it's writing outside the workspace)

**Open sessions in multiple tabs**: open several conversations side by side in one window, just like files; opening something in a new tab now opens it in that tab instead of pushing out the main chat

**AI can now search inside old conversations**: in 2.7.9 it could only find which session something was in; now it can search what was actually said in the session

**Code checkpoint rewind**: if the AI breaks things, you can return to the state at a given moment (it goes back to that moment, rather than undoing one step)

**Model menu is now a slider**: pick thinking effort by dragging, ChatGPT-style, instead of digging through a submenu

**Market redesign**: goes from a resource catalog to a discovery-style store, with plugins and apps merged into one category

**Plugin capabilities opened up**: plugins can add their own features to the editor (obsidian-latex-suite has been ported — quick math input), can read your vault read-only, and support both Chinese and English

**Editor gaps filled** (on par with AFFiNE): slash menu, in-page find, block selection, list folding, code block toolbar, drop-target hints while dragging, link cards

**Paragraph Tab = indent**: Tab / Shift+Tab changes a paragraph's indent level (no longer converting it to a list), and the indented subtree moves along as a whole

**See what you're spending**: cost gate and auto-compaction notices, a Context view (window source / breakdown of injected sections / instruction file list), and visible thinking effort

**Mobile**: rounded corners now fit the sidebar's peeking edge; the drawer's peeking edge is wider and body text is one size larger

- **Security fix**: shared note pages could expose frontmatter as body text (canvas notes leaked their coordinates too) — this only happened with files using CRLF line endings
- Fixed: the canvas mode pill didn't show when a note was restored on startup
- Fixed: in narrow panes the last message was covered by the floating input card
- Fixed: reference chips, empty state and width memory in the sidebar chat
- New whiteboard engine (zsviczian fork): 5 stroke widths, a compact panel, custom pens

## 2.7.9 (2026-08-13)

- **Fixed: folding a heading "folded everything to the end"** — folding should stop at the next heading of the same level, but it often swallowed the whole rest of the note. The root cause was that headings sitting in the middle of a paragraph were invisible to folding (Enter in the editor = a line break within the block); boundaries are now found line by line, and fold ranges match Obsidian
- **Fixed: heading lines couldn't be dragged** — the fold arrow sat right on top of the drag handle, so clicking the handle folded the heading instead. The arrow is now positioned by the left gutter layout and no longer overlaps the handle
- **Fixed: editing online on several devices at once stalled the IME and swallowed what you'd just typed** — as soon as another device (or the AI, or Obsidian) saved, the editor you were typing in was remounted entirely, the IME candidate window disappeared, and unsaved characters vanished with it. External changes now wait until you stop typing before merging, and merging never overwrites the other side's changes in return
- **Fixed: quota failed to load and the profile page wouldn't open in the mobile app**
- **The web version in mobile browsers gets the full account surface**: tap your avatar to see remaining quota and use reset cards; the profile and purchase pages open in the same tab (previously tapping did nothing), and your sign-in carries over automatically, so there's no need to sign in again
- **Fixed: clicking "Upgrade membership" in the web version just reloaded the app** — the purchase page wasn't being forwarded correctly
- **Smooth cursor is now off by default**: it used to be on by default, and now you turn it on yourself in Settings (after updating, the cursor feels like the native system cursor again — this is intentional)
- **Fixed: in the iOS web version, the cursor was drawn in the wrong place while the soft keyboard was up** — on touch devices, the native system cursor takes over while the keyboard is on screen, and control returns once the keyboard is dismissed
- **AI can now search your past conversations**: new session search, so asking about "that plan we discussed last time" no longer gets "I can't see the session list"; matching sessions show up in the chat as clickable links, so you can open one and pick up right where you left off
- Fixed: the load-on-demand tools in the coding preset (web search, session reading, note read/write, etc.) all actually failed to load

## 2.7.8 (2026-08-07)

- **Fixed: opening the block menu in a note pinned the menu to the top-left corner of the window** — the menu was measured before it had rendered, so it got sentinel coordinates. It now always opens next to the handle, with an automated test to prevent regressions. The menu's four icons were also switched to the same set as the other context menus
- **Opening a cloud workspace no longer "takes forever to load"**: directory trees you've already viewed are snapshotted and appear instantly on cold start, with real data catching up in the background; the mobile app also pre-warms after launch instead of waiting until you open the workspace drawer to start requesting
- **Note sidebar sections can be reordered by dragging**: grab a section title to drag any of the five sections — Pinned / Online sync / Shared with me / Collections / Note tree — and the order is remembered. Dragging and renaming note rows inside the sections is unaffected
- **Drag a note from the sidebar into the body = insert a reference**: notes land as `[[links]]`, images / PDFs / attachments land as `![[embeds]]`
- **Opening the web version in a mobile browser now gives you the mobile UI** (built from the same source as the Android app) instead of a squashed desktop layout
- **Mobile: switching away from a Space and back returns you to the note you were last viewing**
- **Calendar no longer swallows untitled events** — they show on the grid as "Untitled" and open for editing as usual
- **Market**: lists and details show skeleton screens while loading; the "Updates" page honestly shows that it's scanning while it scans, instead of briefly flashing "All up to date" first
- Fixed: after switching accounts, the workspace briefly showed the previous account's directory tree
- Fixed: images on the first screen of cloud notes occasionally failed to load (a manual refresh was needed)
- Fixed: when the background connection failed to start, the whole session silently lost contact — it now retries three times automatically and tells you clearly if it still fails
- **Security**: link previews in notes now only fetch public addresses (previously they could be tricked into requesting internal network addresses), with timeouts and size limits added so huge pages no longer stall the preview
- The cancel-membership endpoint always returned an error before (fixed on the server, so it already works without updating the client)

## 2.7.7 (2026-08-05)

- **Fixed: tapping a note / file on mobile "looked pressed but didn't open"** (most noticeable in Amadeus) — when the main view was already an editor, tapping another note didn't notify the UI, so it kept showing the old one. Now whatever you tap opens, with an automated test to prevent regressions
- **Fixed: file icons (especially md) disappearing every now and then**, both in lists and on note titles — both causes are fixed: icons no longer stay blank after the icon data fails to load (it retries automatically); and after tapping a folder / a row with child notes on a touch screen, icons were permanently hidden by the "swap to arrow on hover" rule (no longer swapped on touch)
- **Fixed: tapping the avatar in the ⋯ menu on mobile did nothing** — mobile was missing the account interface; tapping now opens the full account menu (remaining quota / reset cards / invites / user center / sign out)
- **Mobile UI overhaul (Obsidian style)**:
  - Minimal top bar: just the left/right sidebar toggles, a **tab switcher** (with a count; tap to open a list where you can switch, close and create tabs) and ⋯
  - The left and right panels now **push content aside**: as a panel slides in, the body is pushed intact to the other side; tap or swipe back to dismiss it; iOS-feel animation
  - The **Space switcher moves to the bottom of the left panel** and stays there, with the account card and the settings entry below it; account and settings no longer appear again in the ⋯ menu
  - The **note editing toolbar** stays at the bottom: insert (/ menu), upload file, undo, redo, dismiss keyboard; when the keyboard is up, it sits right above it
  - Note cover images now **run edge to edge**, and the body's side margins are halved
  - Supports Android's **predictive back** gesture; Back dismisses in order: popovers → panels → in-page back → close tab
- **When a note is renamed / moved, `[[references]]` across the whole vault follow automatically** (desktop, including cloud vaults): renaming, moving, and renaming / moving an entire folder all rewrite the notes that reference it; ambiguous duplicate names get the path filled in automatically, and aliases and anchors are preserved as-is; content inside code blocks is left untouched

## 2.7.6 (2026-08-04)

- **Fixed: the "Select workspace" dropdown on mobile didn't respond to taps** (only a long press would select) — the search box in the menu auto-focused and popped up the soft keyboard; the moment you tapped an item the keyboard retracted and the whole menu shifted under your finger, so the tap missed. Mobile no longer auto-focuses (desktop is unchanged); the model picker had the same problem and is fixed too
- **Inbox: official notices can carry rewards** (reset cards / points / membership time) — open the notice and tap "Claim" to receive them, and they're marked with 🎁 in the list; notices can have an expiry date, and expired ones are archived automatically — you can still browse them, but can no longer claim them
- **Invites and redeem codes**: invite rewards are now configurable items (what the inviter and the invitee each get is set by the platform); redeem codes gain an "Item" type; the points section of the account center is trimmed down to "Balance + Top up / Redeem reset cards in place / Redeem code", and the invite card moves into your profile (with your invite link and the number of people invited)
- **Cloud fixes, already in effect without updating**: "Failed to load session list" on the web version / mobile; and having to force-refresh manually to see a new release of the web version — it now picks up the latest version automatically

## 2.7.5 (2026-08-04)

- **Account menu (new)**: click the avatar in the bottom-left corner to open the full menu — remaining quota (weekly / daily percentage + next reset date), upgrade membership, use a reset card, invite friends, user center, sign out
- **Quota is now weekly** (it used to be monthly; the daily quota is unchanged): running out **no longer cuts you off mid-way** — the current conversation turn is guaranteed to finish, and any overage carries over into the next period. There are also two new ways to recover: **reset cards** (buy them with points in the store, or get one issued by an admin; using one restores this week's quota immediately) and an **"Auto-deduct points" switch** in the user center (off by default; when on, points are deducted automatically once quota runs out so you can keep going)
- **Calendar can connect external calendars**: subscribe to Google / Outlook / Apple ICS URLs, or import a local `.ics` file directly (read-only; recurring events, all-day events and time zones all line up)
- **Note editor**:
  - **Fold sections** from the left of a heading (like Obsidian), and the fold state is kept when you reopen the note
  - Moving the cursor into a heading line **reveals the raw `#`**, while the heading size stays the same
  - Reference / embed blocks gain an **"Open" button** — click it to open the referenced content, or ⌘/Ctrl+click to open it in a new tab
  - The inline toolbar's **"Link" button is fixed** (previously clicking it did nothing at all)
  - Fixed a batch of cursor issues: the up/down arrows **got stuck and couldn't leave** heading / numbered list / wikilink / table / code block / formula lines; pressing Backspace on a heading line made the whole editor **lose focus, so every following keystroke did nothing**
  - The title in the note top bar is now truly centered (it used to always sit half a button group off to the left)
- **Dashboard**: a card can hold **any view** — Calendar, to-dos, Inbox, activity log, search, graph, built-in browser, terminal and plugin views all work
- **Loading experience reworked across the board**: switching notes / opening sessions / expanding sidebar trees now shows **skeleton screens** instead of a blank area or a fake empty state like "Please select a note"; clicking a file navigates first and then loads; network requests now have timeouts (previously a hung request left the UI spinning forever); if one panel fails to load, only that area collapses and can be retried, instead of the whole app turning into an error page
- **Two cloud sync fixes**: the web version / mobile finally show **"Sync vault sections"** (previously all cloud content was lumped together); **subpages can be checked individually** for syncing, and you can tell which ones are "Synced"
- **Workspace files panel**: only the current workspace stays visible; the rest are tucked under "Show all workspaces"
- **Chat**:
  - The task overview's "Sources / Outputs" now lists **the most recently used items first**
  - Errors are no longer English error codes but explanations you can act on (quota used up, per-turn cost limit exceeded, input too long, etc.)
  - Fixed: in a new conversation, **the model jumped back to the default after sending** — previously only the display before sending showed the model you used last, while the message actually went out with a different model
  - Fixed: after Agent Desk opened a note, **an undeletable box appeared at the end of the chat input line**
- **Settings**:
  - "Tangu" is demoted from a top-level category to a subcategory under Forsion
  - The three model slots — auxiliary LLM / image recognition / image generation — all switch to **dropdowns** instead of laying out hundreds of models in one row; "Default model" no longer has to be typed in by hand
  - The environment check supports **"Let Tangu install it"** — hand missing Node / Python and the like straight to Tangu to install, and it picks a package manager that actually exists on this machine
  - **Bundled Node runtime**: works even without Node installed (if the system has one, the system's is used and nothing is taken over)
  - Web search: Zhipu now offers selectable **search tiers** (the default is switched to Quark, which is more accurate for long-tail Chinese queries)
- **Agents / engine**:
  - **Image recognition fallback** — when the main model can't see an image pasted into chat, the image is converted to text first and then passed along; new "Image recognition" setting with three modes (Auto / Always / Never)
  - **DeepSeek V4 support** (1M context + thinking effort); fixed V4 being misjudged as "able to see images", which wrecked the whole conversation turn
  - Background agents gain a **clone mode**: they make their judgment in passing within the full context instead of starting a separate turn
  - **Session summaries**: preview them by hovering in the sidebar; `[[` can reference sessions; `/export` now exports everything in high fidelity
  - Web fetching hardened: `web_fetch` no longer blindly follows redirects (a security hole), and body extraction is rewritten — less noise, and huge pages no longer stall
- **Bluebird Favorites plugin 1.4.1**: run queue (paste several in a row to queue them; keeps running and saving when you switch away), a progress step bar, a history list (cover / duration / author), a word-count banner and chapter jumps on the result page, JSON export; **Bilibili videos can play embedded**, and clicking a timestamp jumps there and plays
- **Plugins**: every plugin automatically gets a "Working folder" setting; the default workspace for sessions moves to `Sessions/` in the vault

## 2.7.4 (2026-07-31)

> Identical to the previously released 2.7.4-beta.1; if you already have the beta installed, just update.

- **Dashboard (new)**: a new kind of note — lay out cards freely on a 24-column grid, where a card can hold anything a note can (body text, images, embedded notes / databases / whiteboards), plus three function cards: clock, weather and web page. Once it's arranged, you can "Lock" it into browse mode (no dragging or text editing, but links still work and the clock keeps ticking). It's still a regular note, so search, wikilinks, cloud sync and opening in Obsidian all work as usual
- **Whiteboard overhaul**: choose a **finite paper size** (A4/A5/B4/B5 + portrait/landscape) and you can't draw off the page; **multi-page documents** — the page strip has a "+ New page" button at each end, and you can switch between vertical and horizontal layout anytime (content moves along with its page when you switch); **grid** horizontal and vertical lines toggle independently, each with its own spacing, and opacity is adjustable; **compact panel** (the toolbar collapses into a single row at the bottom). Also fixed drop-point offset, the paper drifting while panning, and flickering when pushing against the paper edge
- **Automation**: insert a **button** into a note that runs a preconfigured rule with one click; new "Manual (button)" trigger; database **content changes** can also be a trigger condition, and actions can **add a row / update a row**
- **Automation suggestions in chat**: when the conversation touches on something worth automating, a few clickable chips appear at the end of the reply — clicking one is the same as sending that sentence yourself, and no rule is created at that point
- **A batch of note editor updates**:
  - Callout folding interaction is finalized — **click the title line to fold / double-click to view source**, and it collapses automatically on blur; tokens like `[!note]` no longer stay visible; the left vertical bar is removed; titles support block-level syntax like `##` and `- `; expanding and collapsing are animated
  - New **`</>` view source** button: hover over the top-right corner of a formula, an image / PDF / file embed, or a plugin block and click it to see the literal source; it restores automatically when the cursor leaves
  - `[[ ]]` wikilink completion now also suggests **attachments and databases** (previously they never made it into the list once you had lots of notes)
  - Blank lines are no longer saved as `<br />` (reported as "mysterious `</br>` all over the file"); inline `![[image]]` can now sit mixed in with text; after two blocks are merged the cursor lands **at the seam** instead of at the end of the paragraph
  - When deleting a note, attachments referenced only by that note can be deleted along with it (it asks first and can remember your choice)
  - Slash menu icons are unified into one set (previously the plugin path had no icon library at all — it was all emoji)
- **Appearance**: **fonts for three slots** — UI / body / monospace — are customizable (leave blank to follow the theme); scrollbars are transparent when idle and appear only while scrolling or hovering; the gap between the top tab bar and the content is tightened
- **Chat**: `/compact` now has a progress bar (previously it just popped up a single notice and nothing followed); the slash menu can be summoned from **anywhere** in the input box, without clearing what you've already typed
- **Computer Use**: the virtual mouse and the target window's edge glow **are finally visible** (the edge glow had never actually been drawn before); clicks no longer steal focus; first install / upgrade no longer requires typing commands in a terminal
- **Mobile catch-up**: notifications now pop up; 20+ dialogs that "did nothing when tapped" (new folder, add property, save as collection…) are fixed; font settings no longer revert after a restart; the command palette / quick switcher / Achievements entry points went from "dead when tapped" to actually working
- **Agent capabilities**: subtasks can run **in parallel** and inherit the current context; new **self-brainstorm** (the same persona splits into several perspectives that critique each other, then combines the results); long tasks wrap up more solidly (output paths, literal names and web deliverables are self-checked); when command-line output is truncated, the full output is saved to disk and its path is provided
- **One-stop Windows updates**: installs silently and restarts automatically, instead of dropping you back into the setup wizard
- **Settings "Forsion plugins" page**: fixed the layout of the documentation in the details view, built-in / external plugins are split into two sections, and card styling is unified
- **Removed "Claude subscription sign-in"**: that entry kept failing with `Redirect URI … is not supported by client`, and it turned out it was impersonating Claude Code's client identity, so it has been removed entirely. To use a Claude subscription, run your local Claude Code directly under "Runtime engine"; if you have an Anthropic API key, you can connect directly (newly supported)

## 2.7.3 (2026-07-28)

- **Web apps can be listed on the Market**: Web apps published from Coding Space can apply for listing with a one-line description; once approved by platform review, they appear under "Market → Web apps" and open with one click. Check the status anytime in publishing management, where you can withdraw or unlist; rejected applications come with a reason and can be resubmitted after changes (publishing itself still needs no review)
- **Web apps can use cloud agents directly**: A single line of `forsion.ai.agent` in a page starts a cloud agent conversation (with web search and Python execution); context is managed by the platform, so you don't have to maintain a message array yourself; the model is chosen by the platform
- **Eleven Amadeus editor improvements**: Shift+Enter now does "Split block" instead of "New empty block" (a to-do split off stays a to-do), line breaks within a block are saved as a single newline following Obsidian semantics (reopening a note no longer collapses the whole block), plus line styles, heading levels, emoji, database row order, keeping the cursor when switching between edit/preview, and true split view
- **Dropbox sync now signs in via link**: One click opens the browser for authorization and the authorization code is filled in automatically, with no more manual copying (if the loopback port fails to start, you can still paste it manually)
- **Beta channel**: You can opt into beta updates in Settings (off by default); version comparison now follows standard semver, so you can move back to stable releases after using a beta
- **Auxiliary models**: Models used by background and special agents are now collectively called "Auxiliary models", with a new "Image recognition" slot — when the main model can't read images, images produced by tools like screenshots and image viewing are first turned into text by it before entering the context
- **Coding Space preview now uses the same host as the built-in browser**: Pointer lock (3D / FPS projects), fullscreen and downloads all work, with no need to fall back to "Compatibility mode"
- **Computer Use**: Coordinate clicks no longer bring the target window to the foreground, and the live view is now a persistent capture stream — no more dropped frames, and it adapts to the window size
- **Long tasks are less likely to stall halfway**: If streaming output disconnects midway, it automatically picks up where it left off (up to 3 times per task); before wrapping up, if the to-do list still has unfinished items, the agent is nudged to finish them first; `/verify <command>` can require "done only when it runs green", and if the last attempt still fails it is reported honestly rather than faked as green
- **Interjection queue**: Messages sent while a task is running first wait above the input box (not yet in the conversation) and move in only once actually delivered; each one can be deleted, recalled with ↑, or sent with "Interject now" to interrupt the current task
- **Plan mode can "Approve and start automatically"**, so you no longer need to send a message to get it going
- **Pick up where you left off after an interruption**: Interrupted replies are marked, so in the next turn the agent knows the task isn't finished and won't treat it as wrapped up

## 2.7.2 (2026-07-27)

- Fixed: The Android version showed a blank screen on launch with a "UI rendering error" message. Desktop (macOS / Windows / Linux) is unaffected and identical to 2.7.0; if you have 2.7.0 / 2.7.1 installed, **no update is needed**
- Fixed: Cloud notes on mobile and web were missing a few endpoints (reading/writing plugin custom file types, listing and revoking public links across vaults), so those actions failed when used

## 2.7.1 (2026-07-27)

- Fixed: The Android package wasn't released with 2.7.0 because of a mobile build failure. Desktop (macOS / Windows / Linux) is identical to 2.7.0; if you have 2.7.0 installed, no update is needed

## 2.7.0 (2026-07-27)

- **Agent Desk showcase panel (on by default)**: When an agent finishes its work, it can place the results right beside the chat — notes, images, web pages, code or any in-app view — and while it writes files you can watch a live "Writing" stream. The panel uses the real note editor, so you can edit directly in it; the agent can also take a screenshot to check its rendering and fix the layout itself if it's off
- **Pinned task overview card**: When the window is wide enough, the right side of the chat shows this task's plan, work scope, reference sources and output files; sources and outputs can be opened, and sections are collapsible
- **Approval modes now come in four levels** (Read-only / Approve for me / Full auto / Custom), each with an icon and a one-line description; new sessions automatically carry over the approval mode, model and thinking effort you last used
- **Thinking effort is now sent according to each model's actual capabilities**, expanded to seven levels (Off → Max). Previously it only really took effect on official OpenAI endpoints; now directly connected models such as Anthropic / Gemini / DeepSeek / Qwen / Zhipu / Kimi / OpenRouter / Ollama each receive it in their own protocol, and unsupported levels automatically step down to the nearest supported one
- **The model picker is now a two-level menu** (one page each for model and thinking); when opened, the pill and the menu share the same width
- **18 slash commands added** (`/help` `/status` `/export` `/cost` `/copy` `/retry` `/approval` `/agents` `/tools` `/mcp` `/plugins` `/memory` `/config` `/login` and more), plus support for **custom commands**: just drop an md file into `~/.tangu/commands/`; the body supports `$ARGUMENTS` / `$1..$9`
- **Work scope can include extra folders**: Let an agent read and write multiple directories in one session; each is listed in the overview card and can be removed anytime
- **Drag from the workspace into the chat to reference it**: Sessions, notes and files can all be dragged in, and dropping one creates a reference in the input box; when you drag in a session, the agent can read what was discussed there
- **Project-level instruction files**: `AGENTS.md` / `CLAUDE.md` in the working directory are read automatically (searching upward from the working directory until the project root)
- **Web search can use your own key**: Settings → Models → Web search (Bocha / Tavily / Zhipu / DuckDuckGo); it takes effect as soon as you fill it in, no restart needed
- **Automation upgraded to "trigger × action chain"**: One rule can chain multiple steps — send a notification, run an agent or call a tool directly; schedules are unified into three types, "Daily / At a specific time / Every interval", and event triggers come with a full catalog (including events declared by plugins). The Inbox's "Scheduled send" is retired and scheduled reminders are now handled by Automation (existing scheduled messages are still delivered at their original times)
- **Telegram and QQ support** (previously WeChat only): Settings → Channels shows one card per channel, each with its own enable toggle, credentials, default agent and model, and approval mode
- **Connecting a channel opens a brand-new session** instead of sharing one default session; past sessions stay in the channel folder in the sidebar so you can switch back anytime
- **Inbox can forward to channels**: Push important messages straight to WeChat / Telegram / QQ on your phone
- **Built-in browser**: Open web pages right in the app; links inside the app no longer have to jump to the system browser (can be turned off)
- **Built-in terminal**: A real login shell — vim / top / ssh / colors / Ctrl-C all work properly
- **HTML preview now runs on a local server**: 3D scenes such as three.js, external resource loading, and file import/export in web pages finally work inside the app
- **External MCP endpoint in Settings** (off by default): When enabled, Forsion Desktop can serve as an MCP server for external clients such as Claude Code; copy the setup command right from the panel
- **The startup splash now loops** and only fades out once the UI has actually rendered — no more "the animation finished but the app isn't up yet" with many plugins or a large working directory
- All-new top-right notifications: cards slide in from the right and stack automatically to fill gaps, the countdown pauses on hover, and errors stay until you close them; "Settings → Notifications & status bar" lets you toggle them per event and per plugin (with test notifications)
- New status bar at the bottom of the window that adapts to the current view and Space — current Space, number of running sessions, sync status and progress, backlinks and word count for the current note, and unread Inbox items; each item can be hidden or reordered by dragging, or the whole bar turned off (word count moved here from the editor toolbar)
- **Ribbon split into top and bottom zones**: Spaces on top, commands at the bottom; supports folders, automatically tucks overflow into "…", and lets you pin any command to the command zone; drag-and-drop was reworked so items land exactly where you drop them
- **Settings gets sub-categories**: Long pages (General / Models / Agents / Plugins / Advanced / Skills / Sync) now have a horizontal row of tabs under the title; swipe left or right to switch
- Unified borders and selected states in Settings: no more black borders in dark mode or bright borders in light mode; selection is now a thin line with a light fill instead of a double solid border
- **"Theme" is renamed "Appearance"**; smooth cursor (Word-like cursor gliding) graduates from experimental and is **on by default**
- The new tab page is reorganized by source: Recent / Forsion native / one group per plugin; cards can be dragged into the main area or sidebar to "open where dropped". "Recent" now covers all files and feature views, not just sessions and notes
- You can set which Space opens by default on launch (fixed "the default Space gets overridden by the last layout after a restart")
- Image files open in the app; click to toggle between "Fit to window / Actual size"
- Notes: `![[Note name]]` now transcludes an entire note (previously only `![[Note#block]]` was supported)
- Notes: Attachment uploads show a placeholder first and then swap it in, so you can see progress on slow networks
- Notes: Arrow keys move by visual line within a block and land on the same horizontal column across blocks; read-only blocks such as images / embeds / databases can be passed through (their source shows when selected)
- Notes: Inbox message bodies render with note rules (both `[[link]]` and `![[embed]]` work); the Calendar legend now shows the vault each calendar belongs to
- "Cloud sync" is officially renamed **"Online sync"**
- **Remote sync, round two**: Adds Dropbox; sync mode can be Two-way / Backup only (push) / Restore only (pull), and one-way modes never propagate deletions; a new "Dry run" shows exactly which files will be pushed, pulled or deleted; transfer concurrency, ignore rules and the per-file size limit are all adjustable; sync progress shows live in the status bar and panel; sync now has its own "Sync" section in Settings
- Login credentials now have a single source of truth: command-line `tangu login`, desktop sign-in and sign-out no longer disagree; the account card distinguishes "Signed out / Session expired / Engine not started", so you no longer see "signed in, but the backend isn't running". Signing out on the web now actually revokes that token (across browsers); desktop sign-ins now last 30 days instead of 7
- **Plugin bundles**: One plugin package can ship engine plugins, agents, skills and Spaces together, all set up with a single install; the plugin page in Settings is unified into one page (Forsion plugins + Tangu engine plugins), with bundled content managed as a cascade under the parent plugin card
- **Plugin capability parity**: A new "block surface" extension point lets plugins render **real note blocks** in their own UI. The only difference left between built-in and external plugins is that "built-in ones come pre-installed". Plugins can also send top-right notifications, register status bar items and declare Automation events; Spaces shipped with a plugin appear in the Ribbon as soon as it's installed
- **Coding Space can publish as a web app in one click**: You get a public link after publishing, and visitors pay for AI usage with their own accounts; Desktop adds a "Public" Space to manage published sites and note share links in one place
- Fixed: When Tangu or an external program (Obsidian, the command line) changed an open note, the UI sometimes didn't refresh until the note was reopened, and continuing to type would overwrite what had just been written. Detached windows never received these changes before; they now follow along in real time too
- Fixed: When switching between "Local / Cloud" vaults, the note open in the previous vault was written into the new one
- Fixed: Cloud models occasionally hung "with no output and no error" (heartbeats were treated as data, so the timeout never fired)
- Fixed: Context usage showed zero after reopening a past session; the "Compact context" button in the context progress ring was out of the mouse's reach
- Fixed: The opposite side flashed when expanding a sidebar, the sidebar was forcibly widened after closing split view, and multiple blinking cursors appeared in one message

## 2.6.9 (2026-07-23)

- Fixed: The installed macOS build failed to open, showing "A JavaScript error occurred … Could not find sherpa-onnx-node" on launch (affected downloaded installs of 2.6.0–2.6.8). If you've already hit this on an older version, run `xattr -dr com.apple.quarantine /Applications/Forsion.app` in Terminal to open it, or simply install this version
- After the first successful launch on macOS, the app automatically clears leftover system quarantine attributes inside its bundle — native components such as voice input and the built-in engine no longer need manual Terminal commands
- The local recognition component for voice input now loads on demand: even if it fails to load in some environments, only local speech recognition is affected, not app startup
- The installer now includes the third-party LICENSE/NOTICE files for the remotesync component

## 2.6.8 (2026-07-22)

- The first-launch onboarding page lets you switch between Chinese / English from the top-right corner
- "Connect account / AI service" in onboarding is no longer mandatory: click "Skip for now" to enter the main UI without connecting, and sign in or connect later anytime in Settings
- Fixed: Installing a Forsion plugin from the Market put it in the wrong directory, so it didn't take effect — plugins are now installed to the right location based on their actual type (Forsion plugins and Tangu engine plugins install separately), and reinstalling after upgrading automatically cleans up broken copies left in the old location
- Installing a plugin no longer jumps to the Settings page; instead, click "Open settings" on the plugin's detail page when you need it

## 2.6.7 (2026-07-22)

- New theme "Genesis Glass": native macOS glass, where the shell (ribbon / sidebar / tab bar) melts into the wallpaper behind the window while the main view's paper cards stay solid and body text never shows the background through; works with any color scheme
- Theme settings can now be tuned: select a theme on the settings page to adjust glass intensity, overlay blur, tint vibrancy, borders and more in place (themes can define these options)
- Light/dark mode adds "Follow system"; the Glass theme always follows the system appearance (switching automatically with macOS light/dark)
- Sidebars in secondary screens such as Settings and Market now also adapt to the glass effect instead of being a solid block
- Agents can now use the built-in "Forsion extension development" skill to scaffold plugins / themes / Spaces / agents from the official templates

## 2.6.5 (2026-07-19)

- The default theme is now Genesis classic colors + flat style (all platforms; users who have customized their appearance are unaffected)
- The command palette adds "Zoom in / Zoom out / Reset zoom" commands (also bound to Ctrl/⌘ +/-/0 on desktop)
- The web version is zoomed in 10% by default for more comfortable reading
- Agent memory syncs to the cloud instantly: as soon as a conversation ends, that agent's memory/logs are synced, and opening the memory view automatically pulls the latest from the cloud — memory on mobile/web and desktop no longer lags behind
- Web/mobile sessions now have Historian too: after going idle it automatically summarizes the session title and records the day's log (requires an admin to enable it in the admin console)

## 2.6.4 (2026-07-18)

- Amadeus sharing: publish status indicators added to the note list and page header; subpages inherit their parent page's publish status; public share pages can render databases
- Plugin system: plugins can register custom views (shown in the workspace panel); after installing a plugin you get an onboarding ready card, and can open the plugin directory in one click
- Fixed: Amadeus cloud sync not starting after sign-in, and the cloud sign-in prompt not going away
- Fixed: Sidebar width occasionally jittering (unstable width after dragging)
- Fixed: Speech recognition models no longer mix into the chat model list
- UI: The workspace right panel is collapsed by default and expands with one click when needed (old layouts are migrated once automatically)

## 2.6.3 (2026-07-18)

- Switching notes in cloud mode (web/mobile) is much faster: notes you've viewed switch back instantly, clicks highlight immediately, and very long notes no longer freeze the UI
- Fixed: Sending messages on mobile failed with "unknown app id"
- Mobile UI redesign: sidebar panels go full-screen (no longer running into the status bar), the settings page uses horizontally scrolling tabs at the top, and the overall display is enlarged by 15%
- Mobile supports the system back gesture: close overlays / sidebars / whiteboards and go back level by level instead of exiting the app right away
- On mobile, the sidebar selection now correctly follows when you open a whiteboard/PDF

## Forsion 2.6.2 (2026-07-17)

- **Android: Fixed cloud chat messages failing to send** — the old package reported `unknown app_id` when sending messages (it used a deprecated app identifier); web / mobile / desktop now all use `tangu`, so cloud sessions and the admin "App model configuration" are down to a single copy. **If you have the 2.6.1 or earlier APK installed, please install this version over it**
- **The web version is now titled Forsion** (it used to show Tangu); the web version no longer sends plugin probes to local addresses (red noise in the console)

## Forsion 2.6.1 (2026-07-16)

- **Fixed: Desktop installers failed to launch** — the macOS / Windows / Linux installers from v2.3.3 to v2.6.0 had a packaging defect (app dependencies weren't bundled), showing an `ERR_MODULE_NOT_FOUND` error dialog on launch. It's fixed, and a hard check has been added to the release pipeline so this kind of issue can never ship silently again
- **Android: The app name is now "Forsion"** (it was mistakenly shown as Tangu; the package name and sign-in redirect are unaffected, so you can install over the existing app)
- **Android: Sign-in fixed** — in-app sign-in now correctly points to the official Forsion server (it used to redirect to localhost, making sign-in impossible); self-hosting users can override it with the `VITE_API_ORIGIN` build variable

## Forsion 2.6.0 (2026-07-16)

- **Built-in whiteboard** — "New whiteboard" from the command palette / vault sidebar creates one you can draw on right away: freehand shapes, connectors, text, a library, and light/dark that follows the theme; whiteboards are stored in the vault in the open `.excalidraw.md` format (interoperable with whiteboard tools that support it), `[[Whiteboard name.excalidraw]]` in a note takes you straight there, and they have their own icon in the tree so they're never mistakenly opened as regular notes
- **Native PDF annotation** — annotate PDFs in your vault right in the app: highlight / underline / strikethrough / squiggly / sticky note / text / shapes / bookmarks, with annotations **written into the PDF file itself** (visible in other readers too); includes a thumbnail sidebar and an annotation list, and selecting text pops up the annotation bar
- **Sync local notes to the cloud item by item** — no need to move the whole vault: pick any folder or single note in a local vault and choose "Sync to cloud" to attach it to your cloud vault (two-way sync, works offline, keeps up with renames/moves); image attachments in the body come along; cloud attachments are visible and downloadable under Account → Cloud storage (5MB per-file limit; the sidebar clearly flags anything over the limit)
- **All-new "Automation" Space** — a rule = a trigger (schedule / event) + any agent you choose to run unattended, managed in three columns: rule list / flow builder / trigger history; agents also get their own **schedule** (pure planning reminders, or automatic execution when due; each rule's execution transcript can be reviewed)
- **Achievements** — unlock badges through everyday use (chatting, notes, themes, WeChat remote…); an animation pops up above the input box when you earn one, and the trophy icon in the left bar opens the Achievements panel where you can **claim points**; plugins can register their own achievements too
- **Voice input** — a new microphone in the chat input: choose **local offline transcription** (download the model once, no network needed afterward) or transcription by a cloud / your own provider's model; macOS asks for microphone permission on first use
- **Group chats remember what was said before** — start a group chat mid-conversation and participants can now see the earlier conversation (compressed automatically before being injected, so long chats don't overload it); follow-up messages in the group chat keep the context too
- **Three fixes for the bring-your-own-API-key (BYOK) experience** — ① after you add a direct provider, the model picker consistently lists your models grouped by provider (no longer displaced by cloud models with the same name); ② **you can chat with your own key without signing in to Forsion** (this used to fail with a cloud 401); ③ support for OpenAI's latest official models (gpt-5.x): both regular chat and thinking mode work, **the thinking process is visible**, and "function tools not supported" no longer appears
- **Default thinking depth is now "Medium"** — new sessions reason by default (adjust or turn it off anytime in the model picker); the model menu in cloud sessions explains why only hosted models are listed
- **Per-agent tool allowlists/blocklists** — allow or disable built-in tools as needed on the agent edit page; **Muse can "watch tasks"**: set schedule/event rules to wake it automatically when due (using the local activity log as its data source; can be turned off in Settings)
- **Tangu engine plugins can be installed from npm** — `tangu install npm:<package-name>` fetches the package contents directly, **runs no install scripts**, and places it atomically after verifying integrity for better safety; plugin tools can declare their own approval mode
- **Android version (preview)** — the mobile app ships in step with desktop versions (connects to the cloud by default, local mode also available); web/cloud sessions can now **create custom agents** too (synced with desktop)
- When the model automatically retries after network hiccups, the UI shows "Retry N / M" instead of just waiting; runtime error messages are easier to read
- **Calendar Space fully rebuilt** — the special "Calendar date" and "To-do" properties are no longer needed: any database with a **date property** can now join the calendar via **"+ Add Forsion database"** in the right panel or the database's **View settings → "Add to Calendar Space"**; when adding it, choose which column is the date anchor and optionally which column is the completion checkbox (both can be changed anytime). Each database in the right panel's calendar list can be **renamed / set as default / opened in a new tab / remapped / recolored / removed from the calendar**. Old calendar databases are **migrated automatically**, with no need to add them again
- **Database toolbar enhancements** — the top-right of a database adds **search** (filter rows by title), **open as a full page in a new tab**, and a **View settings** gear; View settings now include **sort** and **filter**
- **To-do list time window + settings** — the top of the to-do list can switch between **Day / 3 days / Week / Month / Custom days** (centered on today, symmetric before and after) and shows only the to-dos in that range; ⚙ settings let you **hide completed** items and sort **alphabetically / incomplete first / completed first**
- **Global quick find** — a new search icon in the Ribbon (or ⌘P) opens a centered panel for quickly jumping by name to **notes / databases / chat sessions**, listing recent items when nothing is typed; "Add Forsion database" in the right panel now uses the same centered search panel
- **Jump from a note's title into the body** — press **Enter** in the title, or **→ at the end** of the title, to go straight to the first line of the body
- **Fixed** — how the completion checkbox on event cards looks in dark/light themes
- **Detached windows (multi-window workspace)** — **drag** any tab **out of the main window**, or **right-click it and choose "Move to new window"**, and it becomes a standalone window (filling the main area by default); you can then **drag other tabs across windows** into it and arrange them side by side. Detached windows **have no left activity bar** (to tell them apart from the main window), and their position / size / layout are remembered and **restored automatically the next time you open the app**
- **Mini floating card mode (with shortcut)** — press **⌘/Ctrl+Shift+M** (or "Open Mini card" in the command palette) to pop up a compact floating card: a fixed **3:4 portrait** ratio, a Space switcher bar on top and the content directly below (a streamlined take on the mobile single-column UI with extra sections removed), **always on top and alongside the main window**; **drag the card to a screen edge and it snaps and collapses** into a thin strip, then **expands again when you hover over it**

## Forsion 2.5.2 (2026-07-11)

- **Notes now support page decorations** — above the title you can add a **large emoji icon** (click "Add icon" to get a random one first, then click it again to change or remove it) and a **cover image** (it opens straight to a set of curated photos; you can also search an online library (Openverse, no setup needed), paste an image link, or upload from your computer; hover to change or remove it; if the library can't be reached you get a clear notice and it falls back to the curated set); both are stored in the note's frontmatter (`icon:`/`cover:`), a common format other note apps can read too
- **Cover picker and cover banner redesigned** — the picker is now a popover anchored next to the button (no longer covering the whole page) with underlined "Gallery / Link / Upload" tabs (the gallery tab opens on curated picks and can also search Openverse), a four-column thumbnail grid with source credits, and a light overlay and outline on hover; **clicking a thumbnail swaps the cover without closing the picker, so you can try several in a row**, and it closes only when you click outside. **The cover banner itself** is redesigned too: it now sits inside the content area with rounded corners; hover and click **"Reposition"** to unlock it, then drag the image up or down to set the focal point (saved in the note; click "Done" to finish; locked by default to prevent accidental drags); a soft gradient at the bottom fades into the page background so it flows naturally into the body; the banner lines up with the body text on both sides and its top sits flush against the toolbar; the picker popover is now a wide horizontal panel that opens below the button and lets you try covers in a row (clicking a thumbnail swaps the image without closing; clicking outside closes it); colors, borders and light/dark all follow the current theme
- **Pinned footer in the notes and sessions sidebars** — **Trash + Vault** in the notes sidebar and **Add local project / Archived** in the sessions sidebar are now pinned to the bottom of the sidebar, so a long list never pushes them out of view; the "Recent" and "Today" entries have also been removed from the notes sidebar
- **Selected blocks can now be controlled from the keyboard** — while editing, press Esc or click a block handle to select a block (highlighted outline): Backspace/Delete deletes, Cmd+C copies, Cmd+X cuts, Cmd+V pastes as a new block, Cmd+D duplicates the block, Enter goes back to editing, and ↑↓ moves the selection
- **Columns are properly fixed** — previously, making columns split the block and every block above it into two halves; now `/columns` or "Move to new column" in the block menu puts only **the current block** on its own row next to a new empty column; **dragging a block onto the left or right edge of another block** (a drop indicator appears while dragging) places it side by side with just that block in two columns, leaving all other blocks untouched
- **Fixed a batch of menus that did nothing when clicked** — New folder, New base, Rename folder, Bookmark, Save as collection and Add property (the desktop app doesn't support the browser's prompt dialog, so all of them now use an in-app input box); "Embed block" now shows an input box when the clipboard has no reference, instead of silently doing nothing; the "Link database" list no longer occasionally comes up empty
- **Fixed: the online cover library returned no results no matter what you searched** — the search parameters exceeded the free library's anonymous limit, so every request was rejected; this is now corrected and both Chinese and English keywords return images (you only get a notice and fall back to curated picks when the service is truly unreachable)
- **Fixed: no external web images could load at all (the renderer's content security policy didn't allow https image sources)** — bookmark card site icons and preview images, URL covers and embedded YouTube bookmarks were all silently blocked by it; they're now allowed and all of the above work again
- **Fixed: after opening the slash menu, the `/` disappeared and you couldn't back out** — typing `/` now leaves the `/` visible in the text, and pressing Backspace deletes it and closes the menu (with an empty menu, one more Backspace cancels outright); when you pick a menu item, the `/` is replaced automatically
- **Undo / redo (Cmd+Z / Cmd+Shift+Z / Cmd+Y)** — note editing supports document-level undo: not just text within a block, but creating, deleting, merging, moving and slash-converting blocks can all be undone and redone step by step (each note keeps its own history after you switch notes, so you never accidentally change another note)
- **After picking from the slash menu, the current block converts in place, the `/` always disappears and the cursor stays put** — choosing Text / Heading / List / To-do / Quote converts **the current block** to that type directly; previously a `/` occasionally lingered in the line, text was lost during conversion, or the cursor lost focus; the root cause was a sync race between the editor and storage, so it's now done as a single transaction inside the editor (delete `/` + convert) and verified item by item with browser automation; only blocks that must stand alone, such as database / table / code, are created below
- **Fixed: typing `/` after a space following text didn't open the menu** — a trailing space at the end of a line is actually stored in the editor as a non-breaking space, so the old "open only after a space" check never matched; now typing `/` at the start of a line or after any space reliably opens the type menu
- **Fixed: typing `#` on a heading line stacked levels deeper or got stuck** — previously typing `## ` at the start of an H1 line turned it into an **H3** (added on top of the existing level, so the line looked like it had several `#`s); now **the level is set directly by the number of `#`s you type** (`## ` on an h1 = h2, `### ` = h3, retyping the same level changes nothing), and the `#`s are consumed as you type and never left behind as text; **typing `- `, `1. `, `> ` or `[] ` on a heading line also converts it straight to a list / quote / to-do** (previously none of these worked on heading lines); Backspace at the start of a heading line still first demotes it to a normal paragraph
- **`[] ` makes a to-do, and numbered lists can start at any number like `5. `** — typing `[] ` (or `[ ] `, `[x] `) plus a space at the start of a paragraph turns it into a to-do (previously nothing happened); an ordered list that starts with `5. ` is numbered from 5; typing `[] ` in a list item turns that item into a to-do in place, and `- ` / `1. ` switch between list types
- **Databases: your selected view is remembered** — switch to another view, leave the note and come back (or restart) and it still shows the view you last picked; it's stored in the note (written as `![[table.db|view name]]`), so the same database embedded in different places can show different views
- **The left sidebar remembers its last view and width after collapsing and reopening** — it no longer jumps back to "Tags" and resets its width every time; collapsing and expanding keeps the view you were on (Notes / Search / Tags), and the left sidebar can be freely resized with its width remembered
- Bullets and numbers in bulleted/numbered lists now have explicitly declared styles, so they always show in any environment
- Details: focusing the title of a new note no longer selects all its text (the full-line blue selection looked like a box around it), and the cursor lands at the end of the line; the outline around the title while editing (especially noticeable in dark mode) is gone too (the global keyboard focus ring was wrongly hitting the title input); the "Type something, or press "/" to pick a block…" placeholder only shows in **the empty block where the cursor is**, and other empty blocks stay blank
- **Deleted notes now go to a trash** — deleting a note, file or folder moves it to `.trash` inside the vault by default (no confirmation dialog anymore); "Trash" at the bottom of the left sidebar lets you browse it, **restore items to their original location in one click**, delete them permanently, or empty it; items in the trash are excluded from search, links and the graph
- **Code blocks fully upgraded** — syntax highlighting (37 languages, colors follow the theme), and on hover a **language picker / copy / wrap** toolbar appears in the top-right corner; the language is simply the ```` ```py ```` fence tag, and changes are written to disk right away
- **Databases: every view can now be filtered** — a "Filter" button on the right of the view tab bar lets you add conditions per column (contains / is / greater than / before / is empty…; only rows matching all of them are shown), and the conditions are saved in the view; **sorting is persisted too** (no longer lost when you switch pages); the view menu lets you **hide columns per view**; a **summary row** is added at the bottom of the table (appears on hover; choose count / sum / average / max / min / checked count)
- **Databases get a new "Relation" column** — a cell can search for and link to notes in the vault directly (stored as a `[[link]]`), and clicking the chip opens the note
- **Hover a `[[link]]` to get a preview card** — after a brief pause you see a read-only preview of the start of the target note; move into the card to scroll it, and it closes when you move away
- **Pasted URLs become bookmark cards** — a URL on its own line automatically renders as a bookmark card (site icon / title / description / thumbnail); **YouTube links embed a player directly**; the slash menu adds "Bookmark"; hover the card and click ✎ to change the URL; the note file simply stores that URL line
- **Folding** — callouts support `[!note]-` folding (click the arrow to collapse to just the first line; the state is written into the note itself); **heading sections can fold**: hover the left edge of a heading line to reveal an arrow that collapses the whole section up to the next heading of the same level (remembered for the current session only)
- **Searches can be saved as collections** — type keywords in the full-text search panel and click "Save as collection"; a "Collections" section appears in the left sidebar, and one click replays that search
- **Pages can have an emoji icon** — click to the left of the title (appears on hover) to pick one, and it shows in the tree too; the icon is stored in the frontmatter `icon:` key, a common format
- **Cmd/Ctrl+F find on page inside the editor** — the floating bar highlights every match (across blocks) as you type, and Enter/Shift+Enter jumps to the next/previous match with automatic scrolling
- **Databases now support multiple views** — the same .db can have several named views, switched with one click from the tabs at the top of the embed: **Table / Board / Calendar / Gallery**; view settings are stored in the .db file, and old files need no migration (they open in the default table view)
- **Board view** — groups cards into lanes by a single-select column (in option order, plus Ungrouped); drag cards to another lane to change their status, and "+ New card" at the bottom of each lane adds straight into that group; if there's no single-select column, one click adds a "Status" column
- **Calendar view** — lays out a month calendar by a date column (date / calendar date), with multi-day ranges shown as bars; hover a day and click "+" to create a row on that day directly, with previous/next month and Today navigation; if there's no date column, one click adds one
- **Gallery view** — a grid of cards showing the title plus a property preview (option chips / checkboxes / human-readable dates)
- **Click a card in Board / Calendar / Gallery to edit it in place** — a row editor card pops up with every property stacked vertically and editable, including deleting the row; the three new views also work in "Note view" (Bases), where dragging a board card changes the note's frontmatter directly
- **Icons fully upgraded** — 30+ icons across the slash menu, database column types, view tabs, database headers and more have moved from characters/emoji to brand-new vector icons (bundled locally, no external dependencies), in the same visual family as the "Zhi" theme
- Click the active view tab (or right-click it) to rename the view, set its grouping/date column, or delete it (the last view can't be deleted)
- **`[[` references are no longer limited to notes** — databases (.db), attachments and every other vault file now appear in completion (with a small icon and a folder subtitle; duplicate names automatically include the path); clicking `[[xxx.db]]` opens a table tab in the app, while other files open with the system app; these file links are no longer treated as "notes not yet created" (no dimmed dashed style, no create prompt, no ghost nodes in the graph)
- **"Link database" added to the slash menu** — lists every .db in the vault to pick from and inserts an `![[database]]` embed directly (unlike "Database", which creates a new one; duplicate names automatically use the full path, so nothing gets mixed up)
- Fixed: option popovers for single-/multi-select cells in "Note view" wouldn't open; clicking `[[xxx.db]]` inside a database cell now also opens it in the app (previously the system app opened the raw JSON)
- **Notes can now be shared for collaboration and published** — for any note in the cloud vault, "Share" in the top bar opens a card: the **Share** tab creates an invite link (with an optional view password, an open period that defaults to 7 days, and read-only/edit permission), and once the other person signs in and accepts, you can collaborate in real time (sub-pages included), with a participant list where you can change permissions or remove people; the **Publish** tab creates a public read-only link in one click that anyone can view without an account, and you can revoke it anytime. A "Shared with me" section appears in the left sidebar; the desktop app **syncs shared pages into a local mirror** (readable offline, with changes synced both ways); the editor top bar shows **avatar dots for online members** (highlighted when on the same page). Sharing and publishing allowances depend on your plan: Free publishes 3 pages; Plus shares 2 pages and publishes 10; Pro shares 10 pages with unlimited publishing
- **Cloud vault + "Local | Cloud" pill slider** — a minimal pill slider now sits at the top of the left "Workspace" panel (above the Sessions/Files/Notes switcher) and switches between the local and cloud worlds in one tap, never mixing them: **Notes** switch to the cloud vault (the whole notes space follows), **Sessions** list only sessions from the cloud workspace, and **Files** show only cloud workspace storage; switching back to local works the same way (the slider only appears in the left sidebar's workspace panel). The cloud vault syncs **continuously in both directions** with your Forsion cloud vault: what you write on desktop reaches the web in seconds, and what the web or a cloud agent writes lands on desktop in seconds; it reconnects automatically after going offline and catches up, and simultaneous edits on both ends never silently lose content (the losing side is saved as an "xx (conflict date)" copy). Local notes never go to the cloud; the single-file limit is 5MB; it turns on automatically when you sign in to your Forsion account (you can pause it in "Settings → Notes")

## Forsion 2.5.0 (2026-07-10)

- **Create sub-pages right from a note with `/page`** — sub-pages go into an `X.fd` folder named after the note, a `[[link]]` is inserted in the body and the sub-page opens right away; files created with `/database` and `/note view` also go into `X.fd`; the parent note's frontmatter automatically maintains a `children:` list
- **New notes put the cursor straight in the title** — the title of a new note is focused and shows a faded "New Page" placeholder, so you can type a name right away (works for every way of creating a note)
- **The slash menu now sorts by match quality** — after typing `/` and a few more characters, candidates are ranked by how closely they match what you typed, instead of always putting "Text" first
- **"Notes as folders" in the tree** — notes with sub-pages become expandable nodes in the left sidebar (the `X.fd` folder itself is hidden); dragging a note onto another note makes it a sub-page of that note; right-click to choose "New sub-note"; renaming or moving a parent note keeps its sub-page folder in step, and deleting it first warns "Contains N sub-files" before deleting them all together
- **Links to notes with duplicate names are now stable** — each `[[` completion candidate shows a folder subtitle, and duplicates are no longer merged into one entry; picking a duplicate automatically inserts a path-qualified `[[folder/name|name]]`; links with a path resolve exactly by that path; bare-name links resolve to the same folder first, then to the note's own sub-pages
- **Clicking a `[[link]]` that doesn't exist now asks before creating it** — no more silently creating a note at the vault root; after you confirm, it goes into the current note's sub-page folder (links with a path are created at that path); unresolved links appear in the body as dimmed dashed text
- **The graph shows "ghost" nodes** — link targets that haven't been created yet also appear in the graph (dashed, dimmed, italic), and clicking one likewise opens the create confirmation
- **More accurate backlinks** — notes with the same name no longer pollute each other's backlink lists and excerpts (fixed on desktop, cloud and mobile alike; for existing cloud data it takes effect after saving or rebuilding the index)
- Note (intentional behavior change): previously, a path-qualified link like `[[a/Foo]]` whose path didn't exist fell back to matching a same-named note elsewhere by file name; it's now treated as unresolved (shown dimmed), and clicking it creates the note at that path

## Forsion 2.4.0 (2026-07-09)

- **Right-click "New base" in the notes tree** — right-click a folder or empty space to create a database (.db) whose file name matches the table title from the start; after that, changing the title in the table or renaming it in the tree keeps both in sync automatically, and `![[embed]]` references in notes follow along without breaking
- **.db databases open like notes** — clicking a .db in the tree opens a table tab in the app (it used to launch the system app with the raw JSON), with a new database-style icon; right-click still offers "Open with the system app"
- **Calendar only shows named events** — rows without a name no longer appear on the calendar as a random code string; an empty name in the editor card now stays empty instead of showing the code
- **To-do items can be clicked to edit** — click a to-do's name in the Calendar Space's left sidebar to open its editor card, where you can rename it, set a time, change properties or delete it
- **Zoomable calendar timeline** — use the +/− buttons in the top bar or Ctrl/Cmd + scroll wheel to zoom the hour height in and out, anchored at the center of the viewport; your preference is remembered
- **Dragging or resizing calendar events now updates times live** — the time range on the event block and the drop indicator changes as you drag, and it's saved only when you release
- Fixed: .db files in subfolders were left out of the calendar/to-do aggregation (they silently went missing)

## Forsion 2.3.4 (2026-07-08)

- **"Test connection" for third-party API keys no longer hangs** — with a wrong key or address, the test now returns a result after a timeout, and while it runs the button turns into "Cancel" so you can stop it anytime, instead of spinning forever
- **Fixed: switching to external CLIs such as Claude Code / Codex hung on Windows** — the root cause was the way `npx` commands were launched on Windows, so the process never started while the app kept waiting; this is now corrected and a handshake timeout is added, so a failed start reports a clear error instead of spinning forever
- **More accurate environment detection on the onboarding page** — fixed node/npm/docker being reported as "Not installed" on Windows even when installed (npm and others are `.cmd` files, and the old probe always failed on Windows); common install directories are now searched too; for Docker it only checks whether the client is installed, so Docker not running is no longer misreported as not installed
- **New "Test connection" button on the onboarding and settings pages** — after switching the network mirror (Direct / Mainland China), test in one click whether the npm and pip mirrors are reachable and see their latency, instead of guessing whether the mirror took effect
- Polished a number of details in Amadeus notes (live formula preview, `[[` wiki links) and the chat input

## Forsion 2.3.3 (2026-07-07)

- **Math formulas in notes can now be edited as you write** — while you're **editing that line**, a formula shows as editable `$…$` source, and it renders as clean KaTeX only when the cursor leaves the line (live preview); `$$…$$` block formulas are centered; a broken formula is only marked red in place and never blanks out the whole note again; prices (`$5-$10`) and environment variables (`$HOME`) are no longer mistaken for formulas
- **Chat input tidied up**: mode / context / model selection are all moved into a single bottom row inside the input box; context usage is now a small ring that only expands into token details on hover, for a cleaner interface
- **Note details**: block highlights only appear on hover/selection and disappear once you start editing; the top title bar drops its glassy look and blends into the background

## Forsion 2.3.2 (2026-07-06)

- **The Market adds two new categories: "Themes" and "Note plugins"** — installed theme packs show up in Settings → Themes right away (no restart); note plugins take effect in Amadeus as soon as they're installed. Both categories support submissions and update checks
- **Plugins can now be uninstalled** — plugins installed from the Market get an "Uninstall" button in Settings → Plugins that deletes the files, clears the settings and restarts the backend in one step (built-in plugins can only be disabled)
- **New Settings → Note plugins page** — enable or disable Amadeus editor plugins, open the plugin folder, or create a sample plugin in one click; plugins can now also live in the global directory `~/.forsion/amadeus/plugins/` and apply across vaults
- **Market security hardening** — listings sourced from GitHub are now pinned to the version that passed review; later pushes from the author must pass review again before they're distributed

## Forsion 2.3.1 (2026-07-05)

- **Amadeus adds "Note view" (each row is a note)** — type `/Note view` in a note to create one: point it at a folder and every note inside becomes a row of the table. The first column, **Page Name**, is the note name (editing it renames the file); the other columns are the note's properties (frontmatter) — edit a cell and it's written back to that note, with the note's frontmatter as the single source of truth. Pointing it at an existing folder automatically imports those notes and their properties as a table (missing columns are added); adding a row creates a note, and deleting a row deletes the note (with confirmation); change a note's properties elsewhere (the properties panel or another editor) and the table updates live
- **Regular database tables now follow the same first-column rule** — the first column, "Name", can't be deleted or change type (in Note view it's the Page Name); existing regular `.db` tables work as before, and both modes coexist

## Forsion 2.3.0 (2026-07-05)

- **The app and installers are now officially named Forsion** — installers are named `Forsion-<version>-<arch>`; on macOS you can delete the old "Tangu Agent 2.0.app" after installing (Windows/Linux upgrade in place automatically)

- **Data directories move with the brand** — `~/.tangu` is automatically renamed to `~/.forsion`, and the default workspace `~/Tangu` becomes `~/Forsion` (done instantly on first launch, with no copying and no data loss); compatibility symlinks are left at the old paths, so existing references from the CLI, WeChat, plugins and so on keep working
- **The app brand is upgraded to Forsion** — the welcome onboarding, window title and About page now use Forsion as the overall brand; Tangu is the name of the conversational agent Space within it

- **Custom Spaces** — "Save current layout as Space" in the command palette saves your current combination of views as your own Space; it appears instantly at the top of the left function bar, and you can right-click its icon to delete it. Recipes are plain data files (`~/.tangu/spaces/<name>/space.json`) that can be shared directly
- **The Market adds a "Spaces" category** — Space recipes can be submitted, listed and installed, and appear in the function bar once installed with no restart (a sample, "Focus", is already live)
- **Inbox fixes** — the + new tab button in the Inbox Space now opens the launcher properly; the right sidebar can now be expanded (showing the workspace by default); the mail list tab is no longer locked and can be closed and dragged; the new tab page in any Space can open the Inbox
- **Sidebars never sit idle** — expanding a sidebar with no default content now shows a drop placeholder instead of doing nothing

## Tangu 2.2.4 (2026-07-04)

- **Amadeus notes are open to everyone** — the "Amadeus" notes Space (WYSIWYG editor, `[[]]` wikilinks, vault, database blocks), previously visible only in developer mode, is now visible by default in the desktop app: enter it from the top of the ribbon, or create notes from the new tab page. It's still being polished — feedback welcome

## Tangu 2.2.3 (2026-07-04)

- **New community plugin: "Voice messages"** — turn it on for a chosen agent and its replies **become voice messages**: in desktop chat they appear as playable voice bars (synthesized only when opened, with duration and progress; click "Convert to text" to expand the text); over WeChat remote, **a playable voice file is attached in addition to the text** (tap to listen). Toggle it "Globally / Per agent" in Settings → Plugins → Voice messages; type **`/voice`** in the chat input to switch to voice and **`/text`** to switch back to text
- Reuses the TTS model you configured for "Read aloud" (Settings → Models → Read aloud); if none is configured, only text is sent and no messages are lost
- Note: WeChat's official bot platform doesn't support sending native voice bubbles (only text, images, files and video), so on WeChat replies are delivered as a "playable voice file" rather than a voice bar
- WeChat native voice uses SILK encoding (the same format as WeChat's built-in voice), synthesized entirely locally with no third party involved; when the split-reply plugin is also enabled, each segment is sent as its own voice message

## Tangu 2.2.2 (2026-07-03)

- **You can now attach "Hooks" to agents (Settings → Hooks)** — at lifecycle points such as before/after tool execution, approval, submission, session start, before compaction and run end, run your own shell commands for deterministic guardrails and automation the model can't bypass (like git's pre-commit): for example "block `rm -rf` when it's detected", "run prettier automatically after every file edit", "send a desktop notification when a run finishes" or "inject project conventions automatically on submit". Scripts receive JSON on stdin and block with exit code 2 or `{"decision":"block"}`; because scripts read JSON from stdin with a common convention, they can be reused across tools. Local only (never runs in the cloud); newly added hooks only run after you click "Trust" in the panel
- **Assistant replies can now be read aloud (TTS voice output)** — every completed reply gets a "Read aloud" button (click again to stop), and Settings → Models adds "Read aloud": enter a model from any OpenAI-compatible speech endpoint (SiliconFlow CosyVoice, OpenAI tts-1, self-hosted Qwen3-TTS and more; a provider can declare its own list of speech models), with voice and speed options; you can turn on "Read new replies aloud when finished" (current open session only); code blocks are skipped automatically and links are read as text only
- **Direct Alibaba Cloud Bailian connection + voice cloning / voice design** — point a provider's baseUrl at Bailian (dashscope.aliyuncs.com) and it automatically uses Bailian's native protocol (the full qwen3-tts-flash family works, and one provider can run both Qwen chat and speech); "Read aloud" adds a **Bailian Voice Studio**: upload 10–20 seconds of speech to clone your voice (¥0.01 each), or describe a voice in one sentence to design one (e.g. "a gentle, clear young woman's voice", ¥0.2 each, playable as soon as it's generated); choosing a voice automatically switches to the matching synthesis model so nothing gets misconfigured; **CosyVoice** (cosyvoice-v2, real-time WebSocket synthesis) and **CosyVoice voice cloning** (finer audio quality; Bailian requires the audio sample to be a public URL) are also supported
- **File previews now open as tabs in the main area** — clicking a workspace file no longer pops up an overlay above the input box (the overlay is disabled for now); instead it opens as a proper tab alongside chats and notes: you can drag it into a split, open several at once, and opening the same file again focuses the existing tab; preview tabs for local files persist with the layout and are restored after a restart
- **Edit workspace .md files directly in the note editor** — local Markdown files in preview tabs open in Amadeus WYSIWYG editing by default (same as notes), and changes are saved back to the original file automatically; frontmatter is preserved as-is; if the file is modified externally you're prompted to "Reload / Overwrite", and it's never silently overwritten; you can switch to source view
- **Types that can't be previewed offer to open in the system default app** — new "Open with default app" (in both the toolbar and the context menu), so unsupported types no longer just say "Can't preview"
- **File panel interactions filled in** — the "Files" tree in the right sidebar now supports single-click to select and double-click to open; a context menu (Open / Open with system default / New file / New folder / Rename / Copy path / Show in file manager / Move to Trash); dragging to move into folders, Alt+drag out to the system, and dragging OS files in to copy them; inline rename and create; and the whole tree refreshes automatically when an agent finishes a run
- Previews cover mainstream types including PDF, images, video, audio, Markdown, HTML (rendered + source), code (including .py syntax highlighting), JSON, CSV, diff, docx, xlsx and pptx
- **First-run onboarding adds an "Agents" step** — after choosing a model you get to know the agent system: view the current roster (including preset assistants) and quickly create one on the spot with a name and a one-line persona; you can also turn on the background agent **Historian** in one click (auto-titles sessions and curates logs and long-term memory, with standalone or assist mode), and more options remain in Settings → Background agents

## Tangu 2.2.1 (2026-07-03)

- **Each tab now has its own back/forward** — the navigation arrows at the top left of the main area now apply only to the current tab's browsing history (switching between sessions ↔ notes ↔ WeChat and so on no longer bleeds across tabs), with new shortcuts **Ctrl+{ / Ctrl+}** (⌘⇧[ / ⌘⇧] on mac); the original ⌘/Ctrl+⌥+←/→ still works, and shortcuts can be rebound in Settings
- **Opening a new view in the current tab switches in place by default (browser-style)** — opening another main-area view from the launcher, a command or the sidebar no longer opens a new tab; to open a new one, use the + button (or ⌘-click a note)
- **Unified "Workspace" sidebar view** — the session list, workspace files and vault are merged into one "Workspace" view that switches automatically with the main view (chat → sessions on the left and that session's workspace files on the right; notes → vault on the left, with the right side auto-locating the note's folder); it can be pinned manually at the top to Sessions / Files / Notes, and the left and right sidebars are independent; old layouts are migrated automatically
- **Unified "Outline" sidebar view** — the chat table of contents and the note outline are merged: it's a message index when viewing a chat and a heading outline when viewing a note
- **The new tab launcher works across Spaces** — main-area views and "Recent" are no longer filtered by Space: from any Space you can start a new session, create a new note, or open a recent note or session directly (Amadeus items still follow the developer mode toggle)
- **The chat input supports `[[` to reference workspace files** — typing `[[` pops up completion for files in the current workspace (fuzzy search; Enter inserts the relative path, which the agent can read directly); local sessions only
- **Sidebars are done with left/right splits for good** — fixed a gap where ⌘\ or the "Split right" command could still cut a focused sidebar into left and right halves (sidebars only allow top/bottom stacking)
- **Empty sidebar placeholder** — after the last view in a sidebar is closed or dragged away, the sidebar no longer disappears entirely; it shows "This sidebar is empty — try dragging a tab here", and you can drag one straight back in
- **Amadeus editor colors now fully follow the theme** — [[wikilink]] links changed from a fixed purple to the theme accent (including light/dark and skin switches), and hard-coded colors such as database popover shadows, danger buttons and the red in context menus are all tokenized; the editor background now follows the same rule as the chat view (the main-area paper shows through, physically sharing the same base color)
- **Editor top-bar breadcrumbs now "expand on hover"** — by default only the current note title is shown (centered); when the mouse enters the top bar, the parent path fades in level by level to the left of the title (the title slides smoothly right while the whole row stays centered), and collapses in reverse when the mouse leaves; parents are muted and the current title is highlighted, and hovering any level lets you click to navigate there; more than 3 parent levels are compressed to "first 2 / … / last 1", the current title is always shown in full, and expanding or collapsing doesn't affect the word count and buttons on the right

## Tangu 2.2.0 (2026-07-03)

- **All-new "Inbox" Space** — the ribbon adds a mailbox-style Space: a message list in the left column (sender / subject / summary / unread dot, with search, All / Unread / Archived / Scheduled filters and right-click management), and a reading pane in the main area (markdown body, archive / delete / mark unread, and one click to start chatting with the sending agent)
- **Agents can now "write to you"** — the new `inbox_send` tool delivers task results, reminders and reports straight to the Inbox, and supports **one-time scheduled delivery** (e.g. "remind me at 9 tomorrow morning"), appearing with an alert when the time comes; the "Scheduled" filter lets you view or cancel messages that aren't due yet
- **New message alerts** — unread badge on the ribbon icon + mac Dock badge + system notifications (clicking a notification goes straight to the Inbox; notifications can be turned off in Settings → General while badges stay)
- **Official announcements go straight to the Inbox** — the Forsion server can send announcements to all or selected users, and the desktop app receives them automatically once you're signed in to a Forsion account (delivered within about 5 minutes, with Forsion shown as the sender)
- **The terminal `tangu` command is set up automatically with the desktop app** — after installing and first launching the desktop app, just type `tangu` in a new terminal to use the CLI (TUI chat, `tangu login` and more) with no npm install; the CLI reuses the desktop app's bundled runtime directly, so **upgrading the desktop app upgrades the CLI**, and if the app is moved or renamed the command is repaired automatically on the next launch

## Tangu 2.1.3 (2026-07-02)

- **The Amadeus "Vault" supports nested folders** — the left-column file view is renamed "Vault", and the folder tree recursively shows subfolders indented by level (folders first, alphabetical, empty folders visible too); directories created with right-click "New subfolder" now really appear nested, notes can be dragged into any level, and breadcrumb navigation expands ancestor folders level by level
- **The vault shows every file in it** — not just .md notes: attachments such as images, PDFs, audio/video and databases (including the attachments/ folder) all appear in the tree (marked 📎); click to open with the system default app, right-click to show in the file manager or delete, and drag them into any folder; when files are added to the vault externally, the tree refreshes automatically
- **Fixed: image attachments pasted or dropped into notes never showed up** — the attachments were actually saved into the vault, but the UI's content security policy (CSP) never allowed the app's own attachment protocol, so all embedded image/PDF/audio/video previews were silently blocked; it's now allowed, and pasted images show up instantly
- **New ⋮ menu at the top right of the note editor** — Export to PDF (A4 pages, keeping the current layout plus images and formulas, always exported on light paper, and revealed in the file manager after saving), Favorite, Show in file manager and Delete note
- **The new tab page (+) is unified across all Spaces** — + in the Amadeus Space no longer creates a note directly but opens the "New tab" launcher, just like the Tangu Space; the launcher lists all main-area and sidebar views available in the current Space (in Amadeus: New note / Today + Vault / Search / Tags / Outline / Backlinks / Graph), and adds **"Recent"** at the top — the specific notes and sessions you opened recently, one card each, one click away
- **Micro-animations** — arrow rotation and subtree slide-in in the vault tree, and staggered entrance for launcher cards; all respect the system "Reduce motion" setting
- **Tab widths adapt to their titles** — tabs with short titles no longer stretch to a fixed width but shrink to fit the content (browser-style); long titles are still truncated with "…" at the original limit
- **Historian runs on a single cycle** — there are no longer separate "titles every N turns / memory every N turns" settings: there's now a single "Maintain every N turns", and titles, logs/memory and assist discussions all follow the same rhythm, so what you set is what you get (old settings carry over automatically; due turns with too little content are still skipped to avoid trivial records)
- **Fixed: environment check falsely reporting "Not installed"** — when the app is launched from the Dock or desktop, the PATH the system gives it doesn't include Homebrew and similar directories, so node/git/docker showed as missing even when installed; the lookup path for detection and install commands is now fixed
- **The "Mainland China" mirror now really applies to guided installs** — install commands in the environment check now also use domestic mirrors (Tsinghua mirror for brew, Tsinghua mirror for pip, npmmirror for npm, Aliyun source for the official docker script); the GitHub proxy for Market downloads now **falls back automatically across multiple sites** (a single proxy going down no longer fails everything); in China the code sandbox base image is now pulled via DaoCloud
- **Linux install commands that need sudo now use "Copy command"** — commands that ask for a password always hang when run inside the app, so now you copy them in one click and paste them into a terminal to run

## Tangu 2.1.2 (2026-07-02)

- **Fixed: reply text occasionally swallowed, leaving only a closing phrase** — when the model "says something first, then calls a tool", that already-streamed text was lost when saved (typical symptom: after a refresh the whole reply is just a short phrase like "NOTHING"); every segment of text is now kept intact
- **Fixed: a different agent answering between two turns of the same session** — the root cause was a race at the moment a new session is created: history loading **overwrote wholesale** the just-selected agent with the server's still-empty config, so the second turn fell back to the default agent (avatar and name changing to Tangu Arioso). The race is now fixed (local config takes priority when merging + corrected creation order), and **the backend writes each turn's active agent through to the session** — sessions previously stuck on the default agent by mistake are corrected automatically with the next message; Historian assist discussions also find the right participant
- **Fixed: background discussions, group chats and subagents interrupted by thinking-mode models** — thinking mode on channels such as DeepSeek rejects some tool-call parameters with "Thinking mode does not support this tool_choice", which made Historian assist discussions fail entirely and occasionally made the final turn of group chats or subagents error out; a compatible approach is now used, and a failed vote only degrades gracefully instead of interrupting the discussion

## Tangu 2.1.1 (2026-07-02)

- **Major build-out of the Amadeus notes Space (preview, currently behind developer mode)** — a step toward a complete, modern note-taking experience:
  - **Search & navigation**: the left column adds Full-text search (jump to a hit with its block highlighted) and Tags tabs; ⌘P fuzzy-jumps to any note; ⌘K command palette integration (⌘N becomes New note, restored when you leave)
  - **Multi-tab editing**: one main-area tab per note, via ⌘-click or right-click "Open in new tab", and the layout is restored after a restart
  - **Graph**: a force-directed graph of the current note's outgoing links and backlinks in the right column — nodes can be dragged (repulsion pushes them apart, they spring back on release), hover highlights neighbors, scroll to zoom, drag empty space to pan, double-click to reset
  - **Database block**: "Database" in the slash menu is ready to use instantly — a standalone `.db` file stored in the vault and embedded in notes as `![[xxx.db]]`; seven column types (text / number / checkbox / date / select / multi-select / link), with the column menu (rename / type / sort) opened by clicking a **column header**; text columns support clickable `[[page]]` / `[[file]]` links that jump straight there; the same database embedded in multiple places syncs live, with auto-save
  - **File paste & inline preview**: pasting any file saves it as an attachment and embeds it as `![[file name]]`; PDFs can be paged through in place and audio/video plays in place (with a draggable progress bar), while other files show as cards that open in the system app on click
  - **Block menu redone**: click the ⠿ handle to the left of a block (press and hold still drags) or right-click a block to open the block menu; the floating icon on the right is removed
  - **@ mentions for pages**: typing `@` pops up candidates (recently opened first), and picking one inserts a `[[wikilink]]`
  - **File list**: notes can be dragged into folders or onto empty space to move back to the root (drop targets highlight); folders are collapsed by default
  - **Callouts** (`> [!note]` and more, 8 color-coded types), **properties panel** (compatible with the common properties format), **templates & daily notes** (a templates/ template library + "Today" in the sidebar), **Favorites/Recent** sections, an expanded slash menu (math / link / image / columns / template / database), and dragging blocks into columns
  - **Fixed: frontmatter from other apps is no longer lost** — previously, properties created by other note apps were silently wiped as soon as the note was edited
- **Background sessions all show up in the "Sub-chats" panel**: @discussions, Historian assist memory discussions and every other background session spawned from the current conversation now stay listed in "Sub-chats" in the right column (with a spinner while running) — open one to watch live or replay it in full; **they're still listed after reopening the session or restarting the app** (previously @discussions vanished on refresh and Historian discussions didn't show at all). Future background sessions of the same kind will hook in automatically
- **Fixed: sidebars often wouldn't scroll** — the window drag region was swallowing wheel events over empty parts of lists; now fixed (benefiting both chat and note sidebars)
- **Fixed: an extra blank line you couldn't type in below note blocks**

## Tangu 2.1.0 (2026-07-02)

- **Muse is now a real agent**: the background Muse is now a visible "Muse" agent in the roster (marked "Background"), with its own persona (SOUL), instructions and long-term memory — customize it just like any other agent. It can see recent activity across your agents and remembers which suggestions you accepted or ignored, so it understands you better over time
- **The Muse workspace is back**: the "Background agents" page once again offers a full TODO workspace — check items off, ignore them, or multi-select and inject them into a session to run in one click (previously view-only); injected tasks now run as the target session's own agent
- **Historian adds an "Assist" mode** ("Settings → Background agents → Historian → Working mode"): in Independent mode (the default), Historian decides on its own and writes to logs/memory; in Assist mode, when it's time, it **branches a short background discussion** off the current conversation and asks that session's agent whether anything is worth recording, and the main agent decides and writes to its own logs/memory itself — your agent has the final say over its own memory. Titles are still maintained by Historian; the first turn of every session always uses Independent mode
- The group chat engine is enhanced accordingly: discussions can inherit context from the source conversation and can skip the moderator summary (for background automation scenarios)
- **Historian fixes**: for agents with "Shared default memory" turned on, Historian previously wrote logs/memory into the wrong folder; group chats and external engine sessions now also get titles/logs maintained automatically

## Tangu 2.0.6 (2026-07-01)

- **Fixed: some Settings options couldn't be clicked** — on macOS, items such as "Community plugins" (and parts of the command palette, update banner and context menus) previously didn't respond to hover or clicks at all, because the window drag region of the underlying UI swallowed mouse events; this is now fully fixed

## Tangu 2.0.5 (2026-07-01)

- **Fixed: crash on launch** — 2.0.x installers were missing runtime dependencies (such as electron-updater), causing the error "A JavaScript error … Cannot find package 'electron-updater'" on open. This version bundles everything and launches normally.

## Tangu 2.0.3 (2026-07-01)

- **Built-in Python, no install needed**: the app ships its own standalone Python runtime, so you no longer need to install Python manually and it won't conflict with your own Python; switch between "Built-in / System" in Settings
- **One-click mainland China mirrors**: first-run onboarding and Settings add "Network environment" — choose "Mainland China" to automatically switch pip / npm / git and Market downloads to domestic mirrors for smoother access to GitHub / npm / PyPI
- **Fixed: false "25MB limit" errors when dropping in files** — files dropped into local workspace sessions are now reliably read by path instead of occasionally being treated as uploads subject to the limit (and no refresh is needed)
- **Fixed: unclickable buttons and broken styles in Settings / Market dialogs**

## Tangu 2.0.2 (2026-06-29)

- **Fixed: in-app updates found a new version but couldn't download it** — installers now use names without spaces, so the update manifest matches the download asset names (effective from this version)
- **Windows blank-screen self-healing**: when the renderer/GPU process crashes, the UI reloads automatically with no need to reopen the app; memory usage in long sessions has also been reduced
- **Expired sign-ins are flagged proactively**: when your cloud sign-in expires, you're told right away and guided to sign in again, without a manual refresh
- **Better plugin installs**: plugins appear in the list as soon as they're installed, are enabled automatically and open their settings; plugins that contribute backend routes are labeled "Restart required"
- **The Market supports versions and update checks**: skills / agents / plugins carry version numbers, and "Updates available" at the top of the Market gathers them for one-click updating
- **Fixed: ZIPs uploaded to the Market with an extra folder level couldn't be read after install** — the manifest is now detected and relocated automatically, and archive leftovers such as `__MACOSX` are filtered out
- **More reliable pasting/dropping files into the chat box**: cloud sessions no longer get local paths they can't read; agents are more aware of files already in the current workspace
- **Group chat avatar and name fixes**: after reopening a session, every message correctly shows the speaker's avatar/name, no longer duplicated or collapsed into the default name
- **Human-like split replies**: the former "WeChat split replies" is generalized into a per-agent toggle that works with any message-style channel
- **First-run onboarding**: after signing in to Forsion you can turn on cloud sync at the same time (syncs your cloud agents)

## Tangu 2.0.1 (2026-06-29)

- **Launches normally without signing in to Forsion**: on first use, a local-only secure token is generated automatically, so the local backend, BYOK and subscription sign-in can run independently; first-run onboarding still appears correctly
- **Fixed: connection race after sign-in** — after a successful sign-in, the app now waits until the backend has restarted with the new token and is ready, so it no longer gets stuck on "Connecting to backend" or fails to load the model list
- **The desktop installer bundles the full skill set**: skills shipped with the app work right after a fresh install
- **Better first install on macOS**: the app is now ad-hoc signed, and the DMG adds an "Applications" shortcut plus first-launch instructions in Chinese and English

## Tangu 2.0.0 (2026-06-28)

- **All-new 2.0: the desktop app is rebuilt on a new engine** — the whole interface now uses a "dockable workbench" engine for smoother panel dragging / split views / resizing, with layouts remembered automatically and restored on restart; all existing features (chat, group chat, WeChat, themes, agents, memory, etc.) carry over
- **Native top tab bar + rounded pill tabs**: one tab bar = view icons on the left | session tabs in the middle | view icons on the right, all draggable / splittable; the active tab is a light rounded pill; "+" at the end of the tab bar creates a new tab in one click
- **New tab = blank launcher**: click "+" to open a blank page listing every view, grouped into "Main area / Sidebar views" (New chat / WeChat / Background agents / Workspace / Outline / Memory / Sub-chat); pick one to open it in the matching area
- **Left function strip**: New, Theme, Light/Dark, Chinese/English, Feedback and Command palette are stacked vertically in a thin strip on the far left, always within reach
- **Sidebar collapse buttons moved to the panel edges**: after collapsing a sidebar the button stays in place, so you can expand it again anytime
- **Settings reorganized into four categories**: Options / AI / Core plugins / Community plugins; Back and Search stay pinned at the top (automatically avoiding the traffic-light buttons on macOS); "General settings" brings Connection and your Forsion account onto one screen
- **Custom keyboard shortcuts**: in "Settings → Shortcuts" you can record / rebind / unbind / reset shortcuts for the command palette and every command, with key-combination conflicts avoided automatically
- **Default agent renamed "Tangu Arioso"** (formerly Xyra; memory / logs carry over seamlessly) with a built-in default avatar; you can remove a custom avatar in "Settings → Agents" (if an avatar goes missing unexpectedly, the default is restored automatically unless you removed it yourself)
- **Launch splash screen**: a "Sacred Tree" animation bridges the gap between opening the app and the UI being ready, eliminating the blank white screen
- The changelog on the About page now supports inline Markdown (code / bold / links render correctly)

## Tangu Go (2026-06-27)
- **Your own messages in chat now show your avatar and name too** (taken from your Forsion account, mirroring the assistant on the opposite side)
- **Cleaner tool calls**: consecutive tool calls are grouped into one collapsible card — collapsed, it shows "Writing / Editing…" or a completion summary (e.g. "Wrote 1 file · Edited 3 files · Ran 2 commands"); expand it to see each step's action, target and lines added/removed
- **Right sidebar "Memory" becomes "Current agent memory"**: it switches live with the session / group chat participants, showing that agent's memory and logs from the last few days (collapsible); with a single agent you can append memory directly
- **Outline and floating outline**: the right sidebar "Outline" lists entries by conversation turn + heading; a new floating outline strip on the left of the message area (expands on hover, jumps on click) makes long conversations quick to navigate
- **Files panel upgraded to a workspace folder tree**: lists local workspaces, expands real disk directories level by level and previews files; the session and file panels work as a linked accordion (entering a workspace expands it and collapses the rest, kept in sync on both sides)

## 1.6.0 (2026-06-27)

- **Themes support "drop-in install"**: put a theme folder in `~/.tangu/themes/<name>/` (containing `theme.json` + `theme.css`) to install a third-party design language; "Settings → Theme" adds two buttons, "**Open themes folder**" and "**Reload themes**" — drop the files in, click "Reload themes", and the theme shows up ready to use immediately, no restart needed
- **Soft** is now a "drop-in example theme": on first launch it's seeded automatically into `~/.tangu/themes/soft/`, so you can use it as is or change its colors / corner radius to make your own theme (Lovable remains built in as the default base and is always available)

## 1.5.0 (2026-06-27)

- The interface now closely follows the Forsion unified design language (LCL) preview and is upgraded to a **dockable workbench**:
  - **Chat shell redesigned**: tool call, approval, to-do, question and other cards are unified as "neutral soft-shadow floating cards", the input box floats, and buttons / pills / icon buttons match the preview; the overall look is lighter with more generous whitespace (avatars and existing information are kept)
  - **Dockable workbench**: **the "Work sessions" panel on the left, the conversation in the middle, and "Files / Outline / Memory / Sub-chat" on the right are all part of the workbench**; every panel is a standalone card with an **icon + name** that can be **freely dragged, resized, grouped / separated and docked** (with silkier dragging); the layout is remembered automatically and restored on restart; the "Sidebar / Right sidebar" buttons in the top bar collapse / expand everything at once; panels collapse automatically when "Settings / Onboarding" is open, and Settings fills the screen
  - **More lively**: subtle animations in many places, such as expanding the session list and opening menus (with the same light feel as "Switch agent"); respects the system "Reduce motion" setting
  - **Themes upgraded to a two-axis "design language × color scheme" model** (aligned with Amadeus / LCL): the **design language** (Lovable flat paper / Soft floating cards) determines structure (corner radius / fonts / floating card layout); the **color scheme** (Cream / Coral / Soft teal / Lavender / Custom) only determines colors — the two are orthogonal and can be combined freely (e.g. "Soft teal + Soft floating cards"). In the Soft language, the sidebar / main area become rounded floating cards on a gradient stage (corner glow, soft shadows, no hard borders)
  - **Golden-ratio default layout**: the conversation takes about 62% in the middle and each side panel about 19%, for more focus; panel sizes / positions are still remembered and restored on restart
  - Panel tabs are **more compact and rounded** (tighter padding, larger corner radius)
  - Light/dark / flat / glass toggles now work consistently across every design language × color scheme
- Old themes are **migrated automatically**: Lovable → Cream, Echo → Coral, Qbird → Soft teal, Dreamer → Soft + Lavender; after upgrading you can freely combine design language and color scheme in "Settings → Theme"
- Fixed: on the **Profile** (account) page, editable cards pushed the "Save" button out of view when their content was too long — text boxes now scroll internally and the button stays visible

## 1.4.0 (2026-06-26)

- The theme system is upgraded to the Forsion suite's unified design language (LCL):
  - New skins: **Lovable** (cream paper · monochrome, default), **Echo** (coral / lavender · rounded), **QBird** (graphite · soft teal), **Dreamer** (lavender / warm peach · rounded, gradient cloud background + soft-shadow floating cards, from the same roots as Amadeus)
  - New "**Custom**" color-picker skin: pick any accent color, and the background gets a subtle tint automatically and adapts to light/dark
  - **Tool call cards** in chat are now unified full-frame cards with soft shadows (aligned with the LCL preview), consistently following skin / light-dark / flat changes
  - New "**Flat / 3D**" toggle: removes card shadows in one click (works in both light and dark)
  - QBird's accent color changes from bright teal to a gentler soft teal (#4d8794), unified with the rest of the suite
  - The old "Plain paper / Monet" themes are retired; after upgrading you're switched to Lovable automatically (you can switch back to another skin in "Settings → Theme")
- Settings now uses **category navigation**: grouped on the left into Appearance / Account / Models / Plugins / Advanced / About, so settings are faster to find
- Plugin settings panels upgraded: support for declarative controls such as "Section / Hint / External link", and plugin UI **follows the theme automatically** (skin / light-dark / flat all stay consistent) — laying the groundwork for a unified plugin look

## 1.3.1 (2026-06-25)

- New "In-app updates": check for updates in one click in "Settings → About"; when a new version is found, a notice appears at the top of the main window
  - Windows / Linux: download and restart to install right in the app, no need to visit the download page manually
  - macOS: when a new version is found, you're guided to the Releases page to download it manually (in-app auto-install isn't enabled on mac yet)
  - Checks silently once at launch; both download and installation require your confirmation

## 1.3.0 (2026-06-25)

- New "External agent engines": at the start of a new session you can choose third-party AI agent frameworks such as Claude Code or Codex instead of the built-in Tangu engine (connected via ACP) —
  - Chat in the main window just like with Tangu, with automatic support for that engine's model selection and slash commands
  - "Settings → Agent CLIs": see the engines detected on this machine and set a default model for each
  - The engine picker only appears when the corresponding engine is "Detected"; a session uses the same engine from start to finish
- New "Group chat mode": multiple agents take turns speaking and voting on the same topic, with an optional moderator summary (local workspaces)
- New "Official account subscription sign-in": run Tangu on your Claude / ChatGPT subscription quota (OAuth sign-in, no API key needed)
- Memory is now "local-first": memory and logs are stored on this machine by default (~/.tangu) and can sync both ways with the Forsion cloud in Settings (manual by default, privacy first)
- More reliable code editing: new structured patches (apply_patch) and a safety gate for local file operations (paths outside the allowed scope require confirmation)
- Fixed: installed Claude Code / Codex occasionally went undetected; cloud sessions no longer mistakenly list local models or show external engines (external engines are only available in local sessions and are mutually exclusive with group chat)

## 1.2.0 (2026-06-21)

- New "WeChat remote": scan a code in "Settings → WeChat remote" to connect your WeChat bot and chat with the Tangu agent directly from WeChat —
  - Appears as a standalone project at the top of the sidebar, with its sessions collapsible underneath
  - In WeChat, use `/new` to create a session, `/list` to list sessions, `/switch <number>` to switch and `/help` for help; reply "Stop" to abort a task and "Approve / Reject" to handle pending actions; a "typing" status is shown
  - The agent can send files / images from the workspace straight back to your WeChat ("Send this file to my WeChat")
  - The main window is used for setup / connection, where you can view and switch the "Currently connected session"
- New "Browser tools": agents can use a lightweight local browser to search the web in real time and interact with pages (`browser_search`, etc.), with DuckDuckGo by default and support for Bing / Google / Baidu
- Custom providers add "Fetch models": after entering a Base URL / API key, fetch the endpoint's available model list in one click, then search and check the ones you want
- Sidebar improvements: the WeChat connection is pinned to the top by default; projects can be reordered by dragging; new session search; "Archive" is now the primary delete action (permanent delete lives in the Archive section)
- New "Quote selection" in chat: select text and a "Quote" button pops up, adding it as a quote block before your next message (like ChatGPT)
- Leaner top bar: the row of status pills (Host / WeChat / Online, etc.) is removed; a notice only appears when disconnected
- Smoother: incoming WeChat messages, toggling background agents and other changes now show up automatically, without manually refreshing the page
- ⚠️ The "background agents" Historian and Muse are still **experimental and currently very unstable**, and may get stuck, trigger repeatedly or show abnormal usage; they're off by default — please try them cautiously in non-critical workspaces, and we recommend keeping them off for real work

## 1.1.0 (2026-06-18)

- New "Context usage bar": below the input box, shows the current model's context usage percentage and this session's token consumption in real time, so you can see at a glance how much room is left
- New "Compact context": when a conversation grows long, one click (the input bar button or `/compact`) summarizes it and continues in condensed form; it compacts automatically near the limit, avoiding overlength errors so long conversations keep going smoothly
- New "Agents" (Normal Agent): create reusable chat personas (system prompt + model + settings) in "Settings → Agents" and switch between them with `/agent` in one click; the AI can also distill new agents on its own during a conversation
- New "Background agents" (off by default; enable them and choose a model in "Settings → Background agents"; their records are isolated and don't appear in the session list):
  - Historian: automatically summarizes session titles as the conversation goes, and maintains your long-term memory and logs when needed
  - Muse: keeps thinking in the background about "what can I do for you right now" and produces a TODO list; multi-select tasks, pick a session and inject them to start running in one click
- New "Background agents" entry in the sidebar: open the Historian / Muse workspace to see their activity and TODOs

## 1.0.3 (2026-06-17)

- Fixed: file operations in local workspaces (preview, open folder, rename, delete, reveal in file manager, drag out) all stopped working and threw an error on click
- New: "Export session log" in "Settings → Advanced" packs all of the current session's conversation and the backend runtime logs into a single JSON file for feedback and troubleshooting
- macOS: the top-left logo and "Tangu" wordmark moved right, so they're no longer covered by the window's traffic-light buttons
- Windows: removed the default top menu bar (File/Edit/View/Window) to match the macOS look
- New `/loop <rounds>` command to adjust the maximum number of loop rounds for a single conversation (default limit raised to 90 rounds), available in both the input bar and the TUI
- When the loop runs out (the round limit is reached before finishing), a clear notice appears; send "Continue" or raise the limit with `/loop`

## 1.0.2 (2026-06-16)

- Fixed: after a fresh install the cloud address defaulted to local (localhost); the built-in default now points to production at api.forsion.net
- Self-hosted / private deployments can still override the cloud address with TANGU_CLOUD_URL in ~/.tangu/.env

## 1.0.1 (2026-06-15)

- Local image recognition: the AI can view images in the workspace or dropped into chat (the view_image tool), with image thumbnails shown in chat
- New developer mode: tap the version number 10 times on "About" to unlock it, then edit the Forsion cloud address or re-enter onboarding
- First-run onboarding adds two steps, "Choose theme" and "Default local folder"; onboarding no longer asks for a cloud address
- Default theme changed to Qbird light; the language and light/dark toggles moved to the top right
- The account card now uses the unified user card style, correctly showing your avatar and membership tier

## 1.0.0 (2026-06-15)

- Added Chinese/English interface switching (Chinese by default); switch from the bottom-left corner of the sidebar or in Settings
- Settings adds an "About" page with the version number and changelog
- Forsion account sign-in moves to the bottom-left corner of the sidebar (avatar / nickname; click to open your account center); the app works fine without signing in
- Models / providers are grouped by provider in Settings and the model picker, collapsed by default
- The workspace now supports rename / new folder / show in file manager / move to trash / drag out
- Fixed: tool calls occasionally ending the loop; scrolling up during streaming output no longer yanks you back to the bottom
