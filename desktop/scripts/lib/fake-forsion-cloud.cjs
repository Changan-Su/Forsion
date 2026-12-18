/**
 * 假 Forsion 云端（台架专用）：按 server 路由的真实响应形状回罐头数据，有状态（用卡、兑换、工单、昵称），
 * 并记下每个请求（method + path + 是否带 token）。给「Forsion 云端」里 Extend 画的个人中心五页拍已登录态的真实截图、
 * 做交互断言用 —— 不连真云端、不碰真账号。
 *
 * 形状出处（改 server 时一起核）：server/src/services/tokenQuotaService.ts getUserQuota、routes/tokenQuota.ts、
 * routes/membership.ts、routes/credits.ts、routes/invite.ts、routes/usage.ts、routes/feedback.ts + services/feedbackService.ts、
 * microserver/brain-api/routes.ts（/brain/users/me，桌面 authStatus 的 whoami）、routes/auth.ts（/auth/me、send-code、password…）。
 * 用法：const cloud = await startFakeForsionCloud({ scenario: 'both' }); … cloud.url / cloud.requests / cloud.close()
 */
const http = require('http')

async function startFakeForsionCloud(opts = {}) {
  const scenario = opts.scenario || 'both' // 'both' 手机+邮箱 | 'email-only' | 'none'
  const LIMIT = { daily: 1000, weekly: 5000 }
  // opts.tieredCards:分档重置卡(server #288 起)—— Max 账号持有 Plus ×1、Max ×2;Plus 卡档位低用不了,能用的 = 2。
  // 不给 = 旧服务端形状(没有 resetCardsByType)。
  const tiered = !!opts.tieredCards
  const state = {
    cards: 2,
    byType: tiered ? { reset_card: 0, reset_card_plus: 1, reset_card_pro: 0, reset_card_max: 2, reset_card_ultra: 0 } : null,
    used: { daily: 880, weekly: 3000 },
    bg: { daily: 120, weekly: 200, autoMain: false },
    pointsAutoDeduct: false,
    nickname: '演示用户',
    avatar: null,
    // 公告(opts.announcement 给了才有;形状 = server GET /api/announcements/pending 的 announcement)
    announcement: opts.announcement || null,
    seenAnnouncements: new Set(),
    tickets: [
      { id: 't1', user_id: 'u1', title: null, description: '笔记同步后图片丢了，重新打开才出现。', status: 'in_progress', user_unread: true, admin_unread: false, created_at: '2026-09-26T08:00:00Z', updated_at: '2026-09-27T10:00:00Z' },
      { id: 't2', user_id: 'u1', title: null, description: '希望 Muse 能按项目分开记忆。', status: 'resolved', user_unread: false, admin_unread: false, created_at: '2026-09-20T08:00:00Z', updated_at: '2026-09-21T09:00:00Z' },
    ],
    replies: { t1: [{ id: 'r1', ticket_id: 't1', author_id: 'admin', author_role: 'admin', content: '收到，已复现，下个版本修复。', created_at: '2026-09-27T10:00:00Z' }], t2: [] },
  }
  const requests = []
  const giftDefinition = {
    version: 1, name: { zh: '云端礼包', en: 'Cloud gift' }, description: { zh: '打开获得 100 积分和 1 张重置卡。', en: 'Open to receive 100 points and one reset card.' },
    icon: '🎁', rarity: 'rare', stackable: true,
    use: { label: { zh: '打开礼包', en: 'Open gift' }, effects: [{ type: 'points', amount: 100 }, { type: 'reset_card', count: 1 }], animation: 'sparkle' },
  }
  const gifts = new Set(['gift-1', 'gift-2'])
  const usedGifts = new Set()
  const bgLimit = (limit) => Math.round(limit * 0.15)
  const quota = () => {
    const d = bgLimit(LIMIT.daily), w = bgLimit(LIMIT.weekly)
    return {
      dailyLimit: LIMIT.daily, dailyUsed: state.used.daily, dailyRemaining: Math.max(LIMIT.daily - state.used.daily, 0), dailyPercent: Math.round(state.used.daily / LIMIT.daily * 100),
      weeklyLimit: LIMIT.weekly, weeklyUsed: state.used.weekly, weeklyRemaining: Math.max(LIMIT.weekly - state.used.weekly, 0), weeklyPercent: Math.round(state.used.weekly / LIMIT.weekly * 100),
      weeklyResetAt: '2026-10-05', monthlyLimit: -1, monthlyUsed: 0, monthlyRemaining: -1, monthlyPercent: 0,
      extraTokenPoints: 0, tier: tiered ? 'max' : 'plus', hasOverride: false, pointsAutoDeduct: state.pointsAutoDeduct,
      pointsBalance: 1234, modelMultiplierCap: -1, // 不限:别的台架的模型表不被锁住
      background: {
        sharePercent: 15, modelId: 'glm-bg', autoMain: state.bg.autoMain,
        dailyLimit: d, dailyUsed: state.bg.daily, dailyRemaining: Math.max(d - state.bg.daily, 0), dailyPercent: Math.round(state.bg.daily / d * 100),
        weeklyLimit: w, weeklyUsed: state.bg.weekly, weeklyRemaining: Math.max(w - state.bg.weekly, 0), weeklyPercent: Math.round(state.bg.weekly / w * 100),
      },
      exchangeRate: 1, resetCardPricePoints: 100, resetCards: state.cards,
      ...(state.byType ? { resetCardsByType: { ...state.byType } } : {}),
    }
  }
  const user = () => ({
    id: 'u1', username: 'demo_user', role: 'USER', nickname: state.nickname, avatar: state.avatar,
    email: scenario === 'none' ? null : 'demo.user@example.com', emailVerified: scenario !== 'none',
    phone: scenario === 'both' ? '13812345678' : null, phoneVerified: scenario === 'both',
  })
  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const url = new URL(req.url, 'http://x')
      const p = url.pathname
      const authed = /^Bearer \S+/.test(req.headers.authorization || '')
      requests.push({ method: req.method, path: p, authed })
      let body = {}
      try { body = raw ? JSON.parse(raw) : {} } catch { /* 非 JSON */ }
      const needAuth = p.startsWith('/api/') && !['/api/features', '/api/auth/region'].includes(p)
      if (needAuth && !authed) return send(res, 401, { detail: 'Not authenticated' })

      // 账号身份
      if (p === '/api/brain/users/me') return send(res, 200, { ...user(), membershipTier: 'plus' })
      if (p === '/api/auth/me') return send(res, 200, user())
      if (p === '/api/auth/refresh') return send(res, 404, { detail: 'Not found' }) // 续期缺席 = Extend 什么都不做
      if (p === '/api/features') return send(res, 200, { payment: true, redemption_codes: true, shop: true, cloud_storage: true, invite_codes: true })
      if (p === '/api/settings' && req.method === 'PUT') {
        if (typeof body.nickname === 'string') state.nickname = body.nickname
        if (typeof body.avatar === 'string' || body.avatar === null) state.avatar = body.avatar
        return send(res, 200, { success: true })
      }
      if (p === '/api/settings') return send(res, 200, { nickname: state.nickname, avatar: state.avatar })
      if (p === '/api/membership/my') return send(res, 200, { membership: { status: 'active', tier: 'plus', plan: { name: 'Plus 月付', tier: 'plus' }, startedAt: '2026-09-01T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z' } })

      // 背包列表不含卡密，逐件揭示才返回；重置卡与已有额度台架共享数量。
      const vouchers = [
        { id: 'voucher-1', itemType: 'api_key', displayName: 'Model credit voucher', source: 'points', acquiredAt: '2026-09-29T12:00:00Z', status: 'active' },
        { id: 'voucher-2', itemType: 'api_key', displayName: 'Cloud storage voucher', source: 'admin', acquiredAt: '2026-09-28T12:00:00Z', status: 'active' },
      ]
      if (p === '/api/shop/inventory' && req.method === 'GET') return send(res, 200, [
        ...Array.from({ length: state.cards }, (_, i) => ({ id: `reset-${i}`, itemType: 'reset_card', displayName: '额度重置卡', source: 'points', acquiredAt: '2026-09-30T12:00:00Z', status: 'active' })),
        ...vouchers,
        ...[...gifts].map((id) => ({ id, productId: 'gift-product', itemType: 'custom_item', itemDefinition: giftDefinition, displayName: '云端礼包', source: 'admin', acquiredAt: '2026-09-30T12:00:00Z', status: 'active' })),
      ])
      if (/^\/api\/shop\/inventory\/gift-[12]\/use$/.test(p) && req.method === 'POST') {
        const id = p.split('/').at(-2)
        const reused = usedGifts.has(id)
        if (!reused) { gifts.delete(id); usedGifts.add(id); state.cards += 1 }
        return send(res, 200, { itemId: id, message: { zh: '已获得 100 积分与 1 张重置卡', en: 'Received 100 points and one reset card' }, effects: giftDefinition.use.effects, animation: 'sparkle', reused })
      }
      if (p.startsWith('/api/shop/inventory/') && req.method === 'GET') {
        const item = vouchers.find((v) => v.id === p.split('/').pop())
        return send(res, item ? 200 : 404, item ? { ...item, codeName: 'Demo voucher', key: 'DEMO-VOUCHER-KEY' } : { detail: 'Not found' })
      }

      // 额度与积分
      if (p === '/api/token-quota/my') return send(res, 200, quota())
      if (p === '/api/token-quota/reset-card/use') {
        if (state.cards <= 0) return send(res, 400, { error: 'no_reset_card', detail: '没有可用的重置卡' })
        state.cards -= 1
        state.used = { daily: 0, weekly: 0 }
        if (!state.byType) return send(res, 200, { success: true, quota: quota(), resetCards: state.cards })
        // 自动挑卡:能用的里档位最低的(Max 账号 → Max 卡),超级卡最后用
        const cardType = state.byType.reset_card_max > 0 ? 'reset_card_max' : state.byType.reset_card_ultra > 0 ? 'reset_card_ultra' : 'reset_card'
        state.byType[cardType] -= 1
        return send(res, 200, { success: true, quota: quota(), resetCards: state.cards, resetCardsByType: { ...state.byType }, cardType })
      }
      if (p === '/api/points/exchange-reset-cards') {
        const n = Number(body.count) || 1
        state.cards += n
        return send(res, 200, { success: true, cardsGranted: n, pointsSpent: n * 100, pricePerCard: 100, newPointsBalance: 1234 - n * 100, resetCards: state.cards })
      }
      // 额度用完后用积分继续(2026-11-13 恢复;09-29 到这之前回 410):回包的 quota 不含 resetCards / pointsBalance
      if (p === '/api/token-quota/auto-deduct') {
        if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'invalid_request' })
        state.pointsAutoDeduct = body.enabled
        const { resetCards: _c, pointsBalance: _b, ...view } = quota()
        return send(res, 200, { success: true, pointsAutoDeduct: state.pointsAutoDeduct, quota: view })
      }
      // 公告:只回最新一条且没看过的
      if (p === '/api/announcements/pending') return send(res, 200, { announcement: state.announcement && !state.seenAnnouncements.has(state.announcement.id) ? state.announcement : null })
      { const m = /^\/api\/announcements\/([^/]+)\/seen$/.exec(p); if (m && req.method === 'POST') { state.seenAnnouncements.add(decodeURIComponent(m[1])); return send(res, 200, { success: true }) } }
      if (p === '/api/token-quota/background/auto-main') { state.bg.autoMain = !!body.enabled; return send(res, 200, { success: true, autoMain: state.bg.autoMain }) }
      if (p === '/api/token-quota/background/convert') return send(res, 200, { success: true, converted: { daily: 10, weekly: 50 }, quota: quota() })
      if (p === '/api/token-quota/my/logs') return send(res, 200, {
        logs: [
          { createdAt: '2026-09-28T10:00:00Z', modelName: 'GPT X', tokensInput: 12000, tokensOutput: 800, pointsCost: 6, success: true },
          { createdAt: '2026-09-28T09:00:00Z', modelName: 'GLM', tokensInput: 300, tokensOutput: 20, pointsCost: 0.37, success: true },
          { createdAt: '2026-09-28T08:00:00Z', modelName: 'GLM', tokensInput: 30, tokensOutput: 2, pointsCost: 0.0004, success: false },
        ], total: 3, limit: 20, offset: 0,
      })
      if (p === '/api/credits/balance') return send(res, 200, { balance: 1234 })
      if (p === '/api/invite/my-code') return send(res, 200, { code: 'FS7K2Q', invitedCount: 3, claim: { eligible: true } })
      if (p === '/api/invite/claim') return send(res, 400, { detail: '邀请码无效或已失效', code: 'invalid_invite_code' })
      if (p === '/api/redemption/redeem') return send(res, 400, { detail: '兑换码无效' })
      if (p === '/api/usage/stats') return send(res, 200, {
        totalRequests: 128, totalTokensInput: 820000, totalTokensOutput: 91000, totalPointsCost: 1240, successRate: 98.4,
        byModel: [{ modelId: 'gpt-x', modelName: 'GPT X', count: 90, pointsCost: 1100 }, { modelId: 'glm', modelName: 'GLM', count: 38, pointsCost: 0.4 }],
        byProject: [{ projectSource: 'tangu', count: 120, tokens: 900000, pointsCost: 1239.6 }, { projectSource: 'ai-studio', count: 8, tokens: 11000, pointsCost: 0.4 }],
      })

      // 安全
      if (p === '/api/auth/send-code') return send(res, 200, { success: true, message: 'Verification code sent' })
      if (p === '/api/auth/bind-phone' || p === '/api/auth/bind-email') return send(res, 400, { detail: '验证码错误或已过期' })
      if (p === '/api/auth/password' && req.method === 'PUT') {
        if (body.currentPassword !== 'Old-Pass1') return send(res, 401, { detail: 'Current password is incorrect' })
        return send(res, 200, { success: true, message: 'Password updated successfully' })
      }
      if (p === '/api/auth/reset-password') return send(res, body.code === '123456' ? 200 : 400, body.code === '123456' ? { success: true } : { detail: '账号或验证码错误' })
      if (p === '/api/auth/logout' || p === '/api/auth/logout-all') return send(res, 200, { ok: true })
      if (p === '/api/auth/delete-account') return send(res, 400, { detail: '验证码错误或已过期' })

      // 个人主页(Extend 0.8.2 起;形状照 server 的 microserver/profile。/account 的跳转这里不答 → 公开页地址探不到,页面不给「复制链接」)
      if (p.startsWith('/api/profile/me')) {
        const pf = state.profile || (state.profile = {
          bio: '写笔记、做插件。', links: [], isPublic: false, skin: 'coral', mode: 'auto', cover: 'mist', frame: 'ring', pinned: [],
          modules: ['stats', 'works', 'activity', 'badges', 'insights'].map((id) => ({ id, show: true, public: id !== 'insights' })),
        })
        if (p === '/api/profile/me/works') return send(res, 200, { works: [] })
        if (p === '/api/profile/me' && req.method === 'PUT') Object.assign(pf, body)
        else if (p === '/api/profile/me/visibility' && req.method === 'POST') pf.isPublic = !!body.public
        else if (p !== '/api/profile/me') return send(res, 404, { detail: 'Not found' })
        return send(res, 200, { profile: {
          username: 'demo_user', nickname: null, hasAvatar: false, tier: 'plus', joinedMonth: '2025-11',
          bio: pf.bio, links: pf.links, skin: pf.skin, mode: pf.mode, cover: pf.cover, frame: pf.frame,
          modules: pf.modules.filter((m) => m.show).map((m) => ({ id: m.id })),
          stats: { totalTokens: 12_860_000, activeDays: 212, longestStreak: 41, currentStreak: 7, installs: 0 },
          works: [], activity: { end: '2026-10-11', levels: Array.from({ length: 371 }, (_, i) => (i * 31) % 5), activeDays: 212 },
          badges: [{ id: 'early', value: 2025 }], insights: { topModel: 'Stub', activeHours: [21, 0] },
          settings: pf, canPublish: true, publishBlockedReason: null,
        } })
      }

      // 反馈工单
      if (p === '/api/feedback' && req.method === 'GET') return send(res, 200, { tickets: state.tickets })
      if (p === '/api/feedback' && req.method === 'POST') {
        const id = `t${state.tickets.length + 1}`
        const now = new Date('2026-09-28T12:00:00Z').toISOString()
        state.tickets.unshift({ id, user_id: 'u1', title: null, description: String(body.description || ''), status: 'open', user_unread: false, admin_unread: true, created_at: now, updated_at: now })
        state.replies[id] = []
        return send(res, 201, { id, success: true })
      }
      if (p === '/api/feedback/unread-count') return send(res, 200, { count: state.tickets.filter((x) => x.user_unread).length })
      const m = /^\/api\/feedback\/([^/]+)(\/read|\/replies)?$/.exec(p)
      if (m) {
        const t = state.tickets.find((x) => x.id === m[1])
        if (!t) return send(res, 404, { detail: 'Ticket not found' })
        if (m[2] === '/read') { t.user_unread = false; return send(res, 200, { success: true }) }
        if (m[2] === '/replies') {
          state.replies[t.id].push({ id: `r${Date.parse('2026-09-28T12:00:00Z')}`, ticket_id: t.id, author_id: 'u1', author_role: 'user', content: String(body.content || ''), created_at: '2026-09-28T12:00:00Z' })
          return send(res, 201, { success: true })
        }
        return send(res, 200, { ticket: t, replies: state.replies[t.id] || [], attachments: [], viewer: 'user' })
      }
      return send(res, 404, { detail: 'Not found' })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  return { url, requests, state, close: () => new Promise((resolve) => server.close(resolve)) }
}

module.exports = { startFakeForsionCloud }
