# Chat with your bots in Discord

Connect one Discord account to the bots in your Bot Workspace. Each bot gets its own channel. Messages in that channel go to the bot’s existing thread, so you can switch between Discord and T3 Code during a task.

Use a private Discord server. Anyone who can read a channel can see the conversation, and Discord keeps its copy after you disconnect. The account you authorize can ask a bot to work on your host and approve its actions.

## Register your Discord app

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and select **New Application**. You only need one application for all your bots.
2. Open **Bot**. Under **Privileged Gateway Intents**, enable **Message Content Intent** and save the change.
3. Select **Reset Token** and copy the token. Keep it private. Leave **Interactions Endpoint URL** empty so T3 Code receives button clicks through the Gateway.
4. Create a private Discord server and a text channel for each bot. Set the server’s **Notification Settings** to **All Messages**. Ordinary replies don’t mention you.

## Connect T3 Code

1. In Discord, turn on **User Settings → Advanced → Developer Mode**. Right-click your profile and select **Copy User ID**. Right-click each channel to copy its ID or link.
2. Open the project’s settings in the web or desktop app. Enable **Bot Workspace** and add the bots you want to use.
3. Under **Discord**, save your **Bot token**. Select **Invite bot** and choose the private server. Grant **View Channels**, **Send Messages**, **Read Message History** and **Manage Webhooks**. If you already invited the bot, open the invite link again or add **Send Messages** to its role. Check that channel overrides allow these permissions too.
4. Save your own ID under **Allowed user ID**. For each bot, paste the matching channel ID or link and select **Save**.
5. Turn on Discord and wait for **Connected**. Send a message in a linked channel and check the existing thread in T3 Code.

## Use the channel

You can send images and files from Discord. T3 Code accepts files up to 50 MiB. Supported images up to 10 MiB appear as images. Messages you send from T3 Code appear silently in Discord with your Discord name and avatar. Queued messages appear when their turn starts, with any edits you made while they were waiting. Only the names of files you send from T3 Code appear there.

Bots post their final replies. For a question or approval, the bot mentions you. Use the buttons or selection menu to answer. When a question accepts text, you can also type a message without attachments in the channel. Answer one question at a time. When a request closes, its buttons disappear and the card shows the result. If someone answers in T3 Code before your text reply arrives, the bot receives your reply as a regular message.

Use the buttons on the approval card to approve, decline, or cancel. While the bot waits for approval, T3 Code queues your messages, including files. It processes them after you answer the request and the current turn ends. If you stop the turn or the provider fails, queued messages stay on hold until you send another message in Discord or T3 Code.

The bot posts a notice if a turn fails or stops unexpectedly and T3 Code cannot resume it. You won't get a notice for maintenance, a turn you stopped or replaced, or a turn that ended because you declined or cancelled an approval. If T3 Code schedules a retry after a restart or a usage limit, the bot waits to see whether work resumes.

While the bot is working, Discord shows the app name in the typing indicator. The bot stops refreshing it while waiting for you or another task. Queued work, preparation and maintenance don't trigger it. The indicator can stay visible for up to 10 seconds after a reply.

## Pause or disconnect

Turn off Discord to pause all channels, or remove a channel to disconnect one bot. T3 Code skips existing messages when you first connect, reconnect after a pause, or change the channel or thread. If you leave the integration on while the host restarts or loses its connection, it catches up when the host reconnects.
