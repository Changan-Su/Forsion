// Test fixture: one mode with the settings row, one without it.
ctx.tangu?.registerChatMode?.({ id: 'make', composer: { make: ['picture', 'video'] } })
ctx.tangu?.registerChatMode?.({ id: 'plain', composer: { placeholder: { zh: '说点什么', en: 'Say something' } } })
