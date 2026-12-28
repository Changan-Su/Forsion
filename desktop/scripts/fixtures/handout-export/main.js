ctx.base.commands.replace('export', () => 'handout')
ctx.base.view('review').insert('header', document.createElement('span'), { id: 'handout' })
