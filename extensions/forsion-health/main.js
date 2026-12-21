const t = ctx.i18n.define({
  zh: {
    title: '健康',
    pairDevice: '此设备需要小米授权才能查看或管理这份健康数据。',
    secureStorage: '无法使用系统钥匙串。请解锁钥匙串或换用支持安全存储的设备，再完成绑定。',
    sessionOnly: '无法确认系统钥匙串已保存本次授权。关闭此页面或切换账号后，可能需要重新授权。',
    changed: '绑定已更新，请刷新后重试。',
    source: '小米运动健康',
    unavailable: '此宿主暂未提供 Forsion 账号连接。',
    signIn: '登录 Forsion',
    signInHint: '登录后即可连接小米运动健康。',
    connect: '绑定小米运动健康',
    connectHint: '授权后可查看每日步数、睡眠和运动记录。',
    offline: '服务器尚未配置小米运动健康。',
    loading: '正在读取…',
    open: '打开小米授权页',
    code: '浏览器确认码',
    confirm: '完成绑定',
    cancel: '取消',
    proofHint: '在小米授权后，将浏览器显示的确认码输入下方。',
    week: '七天记录',
    end: '截至日期',
    date: '日期',
    steps: '步数',
    sleep: '睡眠',
    workouts: '运动次数',
    duration: '运动时长',
    minutes: '分钟',
    hour: '小时',
    refresh: '刷新',
    agent: '允许 Agent 读取健康摘要',
    disconnect: '解除绑定',
    disconnectQ: '解除当前账号与小米运动健康的绑定？',
    disconnected: '已解除绑定。也可以在小米运动健康的「三方数据管理」中撤销授权。',
    empty: '这七天还没有可显示的记录。',
    missing: '— 表示没有可用数据。',
    error: '健康服务暂时无法响应，请重试。',
    invalid: '确认码无效或已过期，请重新绑定。',
    linked: '此小米账号已绑定其他 Forsion 账号。',
    reconnect: '小米授权已失效，请重新授权。',
    retry: '重试',
    relink: '重新授权',
    scope: '未获得健康数据读取权限，请重新授权。',
    noDate: '请选择有效的截止日期。',
    enabled: '已连接',
  },
  en: {
    title: 'Health',
    pairDevice: 'Authorize Mi Fitness on this device to view or manage this connection.',
    secureStorage: 'Secure storage is unavailable. Unlock your keychain or use a device with secure storage to finish linking.',
    sessionOnly: 'Could not verify that this authorization was saved securely. You may need to authorize again after closing this view or switching accounts.',
    changed: 'This connection has changed. Refresh and try again.',
    source: 'Mi Fitness',
    unavailable: 'Account connections are unavailable on this host.',
    signIn: 'Sign in to Forsion',
    signInHint: 'Sign in to connect Mi Fitness.',
    connect: 'Connect Mi Fitness',
    connectHint: 'Authorize daily steps, sleep and workout summaries.',
    offline: 'Mi Fitness is awaiting server configuration.',
    loading: 'Loading…',
    open: 'Open Xiaomi authorization',
    code: 'Browser confirmation code',
    confirm: 'Finish linking',
    cancel: 'Cancel',
    proofHint: 'After authorizing Xiaomi, enter the confirmation code shown in your browser.',
    week: 'Seven-day history',
    end: 'Ending on',
    date: 'Date',
    steps: 'Steps',
    sleep: 'Sleep',
    workouts: 'Workouts',
    duration: 'Active time',
    minutes: 'min',
    hour: 'h',
    refresh: 'Refresh',
    agent: 'Allow agents to read health summaries',
    disconnect: 'Disconnect',
    disconnectQ: 'Disconnect Mi Fitness from this account?',
    disconnected: 'Disconnected. You can also revoke access in Mi Fitness under Third-party data.',
    empty: 'There are no available records for these dates.',
    missing: 'A dash means data is unavailable.',
    error: 'Health data could not be loaded. Please retry.',
    invalid: 'Invalid or expired confirmation code. Start linking again.',
    linked: 'This Xiaomi account is linked to another Forsion account.',
    reconnect: 'Your Xiaomi authorization has expired. Authorize again.',
    retry: 'Retry',
    relink: 'Authorize again',
    scope: 'No health permissions were granted. Authorize again.',
    noDate: 'Choose a valid end date.',
    enabled: 'Connected',
  },
});
ctx.addStyle(`
.fh-content{max-width:820px;margin:0 auto;padding:clamp(16px,4vw,44px);display:grid;gap:18px;color:var(--text);font-family:var(--font-ui)}
.fh-content h2,.fh-content p{margin:0}.fh-content p{color:var(--text-muted)}.fh-group{display:grid;gap:12px}
.fh-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.fh-row button,.fh-row a{width:fit-content}.fh-content a{color:var(--accent-ink)}
.fh-table{overflow-x:auto}.fh-table table{width:100%;font-variant-numeric:tabular-nums}.fh-table td,.fh-table th{text-align:end;white-space:nowrap}.fh-table td:first-child,.fh-table th:first-child{text-align:start}
.fh-settings{border-top:1px solid var(--border);padding-top:16px}.fh-content input[type=checkbox]{width:auto}.fh-error{color:var(--text)}
`);
// Without a cross-window lock, existing keys remain readable but neither store is changed.
const locks = typeof navigator !== 'undefined' && navigator.locks;
async function withKeyStore(current, task) {
  let entered = false;
  if (locks?.request) {
    try {
      return await locks.request('forsion-health:space-keys', () => {
        entered = true;
        if (current()) return task(true);
      });
    } catch (error) {
      if (entered) throw error;
    }
  }
  if (current()) return task(false);
}

async function secretName(accountId) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(accountId));
  return 'space.' + Array.from(new Uint8Array(hash, 0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const hasValue = (value) => typeof value === 'string' && value.trim().length > 0;
const entry = (data, accountId) => (Object.hasOwn(data, accountId) ? data[accountId] : undefined);

async function readKeyData() {
  const data = await ctx.loadData();
  if (data === null) return {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
  return data;
}

async function clearLegacyKey(accountId, previous, current) {
  if (!current() || !hasValue(previous)) return;
  try {
    // A writer outside the lock can still race the final read and save. The host has no conditional write.
    const latest = await readKeyData();
    if (!current() || entry(latest, accountId) !== previous) return;
    const remaining = { ...latest };
    delete remaining[accountId];
    await ctx.saveData(remaining);
  } catch {
    console.warn('[health] Could not remove the old device key from plugin data.');
  }
}

async function setSecret(name, value, current) {
  await ctx.secrets.set(name, value);
  if (!current()) return false;
  // Do not retry an unverified write during this operation.
  try {
    if ((await ctx.secrets.get(name)) === value) return true;
  } catch {}
  console.warn('[health] Could not verify the device key in the keychain.');
  return false;
}

async function readSpaceKey(accountId, current, locked) {
  let name, secret;
  if (ctx.secrets) {
    try {
      name = await secretName(accountId);
      if (!current()) return;
      secret = await ctx.secrets.get(name);
    } catch {}
  }
  if (!current()) return;
  let stored;
  try {
    stored = entry(await readKeyData(), accountId);
  } catch (error) {
    if (!hasValue(secret)) throw error;
    console.warn('[health] Could not read plugin data. Skipping device key cleanup.');
    return secret;
  }
  if (!current()) return;
  const legacy = hasValue(stored) ? stored : '';
  if (secret !== null && !hasValue(secret)) {
    console.warn('[health] Keychain unavailable. Leaving device keys in plugin data unchanged.');
    return legacy;
  }
  if (!legacy || !locked) return secret ?? legacy;
  if (secret === null) {
    try {
      if (!(await setSecret(name, legacy, current))) return legacy;
    } catch {
      console.warn('[health] Could not migrate the device key. Keeping it in plugin data.');
      return legacy;
    }
  } else if (secret !== legacy) {
    console.warn('[health] Device keys differ. Using the keychain and keeping both copies.');
    return secret;
  }
  await clearLegacyKey(accountId, stored, current);
  return legacy;
}

ctx.registerView({
  id: 'overview',
  title: () => t('title'),
  icon: 'activity',
  mount(el) {
    const body = document.createElement('section');
    body.className = 'fh-content';
    el.append(body);
    const header = ctx.ui.setViewHead?.(el, { title: t('title') });
    const account = ctx.account;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    let date = today(),
      epoch = 0,
      live = true,
      url = '',
      proof = '',
      status = null,
      temporary = null,
      spaceKey = '',
      data = null,
      note = '',
      error = '',
      busy = false,
      signed = false;
    function node(parent, tag, label, cls) {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (label !== undefined) n.textContent = label;
      parent.append(n);
      return n;
    }
    function action(parent, key, fn) {
      const b = node(parent, 'button', t(key));
      b.type = 'button';
      b.disabled = busy;
      b.onclick = () => run(fn);
      return b;
    }
    async function api(path, method = 'GET', payload) {
      const init = { method };
      if (payload !== undefined) {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(payload);
      }
      const res = await account.request('/wellness/' + path, init);
      const json = await res.json();
      if (!res.ok) throw new Error(json.code || json.error || 'unavailable');
      return json;
    }
    async function run(task) {
      const n = ++epoch;
      busy = true;
      error = '';
      note = '';
      draw();
      const current = () => live && epoch === n;
      try {
        await task(current);
      } catch (e) {
        if (current()) {
          if (e.message === 'device_pairing_required') {
            temporary = null;
            spaceKey = '';
            data = null;
          }
          error =
            {
              secure_storage: 'secureStorage',
              invalid_code: 'invalid',
              link_expired: 'invalid',
              account_already_linked: 'linked',
              reconnect_required: 'reconnect',
              device_pairing_required: 'pairDevice',
              access_changed: 'changed',
              no_scopes: 'scope',
              invalid_date: 'noDate',
              not_configured: 'offline',
            }[e.message] || 'error';
        }
      } finally {
        if (current()) {
          busy = false;
          draw();
        }
      }
    }
    async function load(current, confirmed) {
      if (!account) return;
      const identity = await account.status();
      if (!current()) return;
      signed = identity.loggedIn;
      data = null;
      status = null;
      spaceKey = '';
      if (!signed) {
        temporary = null;
        return;
      }
      const s = await api('status');
      if (!current()) return;
      if (!hasValue(s.accountId) || (identity.userId != null && identity.userId !== s.accountId))
        throw new Error('access_changed');
      status = s;
      const matches = (grant) => s.connected && grant?.accountId === s.accountId && grant.grantId === s.grantId;
      if (!matches(temporary)) temporary = null;
      const active = matches(confirmed) ? confirmed : temporary;
      const key = active?.spaceKey ?? await withKeyStore(current, (locked) => readSpaceKey(s.accountId, current, locked));
      if (!current()) return;
      spaceKey = key;
      if (s.connected && s.configured && spaceKey) {
        const result = await api('summary', 'POST', {
          endDate: date,
          timezone: zone,
          grantId: s.grantId,
          spaceKey,
        });
        if (current()) data = result;
      }
    }
    async function start(current) {
      const r = await api('xiaomi/start', 'POST', { accountId: status.accountId });
      if (!current()) return;
      const target = new URL(r.url);
      if (target.origin !== 'https://account.xiaomi.com' || target.pathname !== '/oauth2/authorize')
        throw new Error();
      url = target.href;
      proof = '';
    }
    function duration(min) {
      if (min === null) return '—';
      const h = Math.floor(min / 60),
        m = Math.round(min % 60);
      return h ? h + ' ' + t('hour') + ' ' + m + ' ' + t('minutes') : m + ' ' + t('minutes');
    }
    function draw() {
      body.replaceChildren();
      header?.update({ title: t('title') });
      const group = node(body, 'div', undefined, 'fh-group');
      node(group, 'h2', t(status?.connected && !url ? 'week' : 'source'));
      if (temporary) node(group, 'p', t('sessionOnly'), 'fh-error').setAttribute('role', 'alert');
      if (error && !(error === 'pairDevice' && status?.connected && !url)) node(group, 'p', t(error), 'fh-error').setAttribute('role', 'alert');
      if (note) node(group, 'p', t(note));
      if (!account) {
        node(group, 'p', t('unavailable'));
        return;
      }
      if (!signed) {
        if (!busy) {
          node(group, 'p', t('signInHint'));
          action(group, 'signIn', async (current) => {
            await account.login();
            if (current()) await load(current);
          });
        }
      } else if (url) {
        node(group, 'p', t('proofHint'));
        const link = node(group, 'a', t('open'));
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        const controls = node(group, 'div', undefined, 'fh-row');
        const label = node(controls, 'label', t('code') + ' ');
        const input = node(label, 'input');
        input.maxLength = 16;
        input.autocomplete = 'one-time-code';
        input.value = proof;
        const confirm = action(controls, 'confirm', async (current) => {
          const { accountId, grantId } = status;
          if (!locks?.request || !ctx.secrets?.get || !ctx.secrets?.set) throw new Error('secure_storage');
          const confirmed = await withKeyStore(current, async (locked) => {
            if (!locked) throw new Error('secure_storage');
            const previous = entry(await readKeyData(), accountId);
            if (!current()) return;
            let name, existing;
            try {
              name = await secretName(accountId);
              if (!current()) return;
              existing = await ctx.secrets.get(name);
              if (existing !== null && !hasValue(existing)) throw new Error();
            } catch {
              throw new Error('secure_storage');
            }
            if (!current()) return;
            const latest = await api('status');
            if (!current()) return;
            if (latest.accountId !== accountId || latest.grantId !== grantId) return null;
            let grant;
            try {
              grant = await api('xiaomi/confirm', 'POST', { proof, grantId, spaceKey });
            } catch (error) {
              if (error.message === 'access_changed') return null;
              throw error;
            }
            if (!current()) return;
            if (grant.accountId !== accountId || !hasValue(grant.grantId) || !hasValue(grant.spaceKey))
              throw new Error('access_changed');
            // Confirmation consumes the code. A storage failure must not send the user back to it.
            temporary = grant;
            try {
              if (await setSecret(name, grant.spaceKey, current) && current()) {
                temporary = null;
                if (existing === null || existing === previous) await clearLegacyKey(accountId, previous, current);
              }
            } catch {
              console.warn('[health] Could not save the device key in the keychain.');
            }
            return grant;
          });
          if (!current()) return;
          url = '';
          proof = '';
          await load(current, confirmed);
          if (current() && !confirmed) note = 'changed';
        });
        input.oninput = () => {
          proof = input.value;
          confirm.disabled = busy || proof.trim().length !== 16;
        };
        input.oninput();
        action(controls, 'cancel', async () => {
          url = '';
          proof = '';
        });
      } else if (status?.connected && !spaceKey) {
        node(group, 'p', t(status.configured ? 'pairDevice' : 'offline'));
        if (status.configured) action(group, 'relink', start);
      } else if (status?.connected) {
        const controls = node(group, 'div', undefined, 'fh-row'),
          label = node(controls, 'label', t('end') + ' ');
        const end = node(label, 'input');
        end.type = 'date';
        end.max = today();
        end.value = date;
        end.disabled = busy;
        end.onchange = () => {
          date = end.value;
          data = null;
          run(load);
        };
        action(controls, 'refresh', load);
        if (!status.configured) node(group, 'p', t('offline'));
        if (data) {
          const wrap = node(group, 'div', undefined, 'fh-table'),
            table = node(wrap, 'table'),
            headings = node(node(table, 'thead'), 'tr');
          for (const k of ['date', 'steps', 'sleep', 'workouts', 'duration'])
            node(headings, 'th', t(k)).scope = 'col';
          const rows = node(table, 'tbody');
          for (const day of [...data.days].reverse()) {
            const row = node(rows, 'tr');
            for (const val of [
              day.date,
              day.steps?.toLocaleString() ?? '—',
              duration(day.sleepMinutes),
              day.workouts ?? '—',
              duration(day.workoutSeconds === null ? null : Math.round(day.workoutSeconds / 60)),
            ])
              node(row, 'td', val);
          }
          node(
            group,
            'p',
            t(
              data.days.some((d) => d.steps !== null || d.sleepMinutes !== null || d.workouts > 0)
                ? 'missing'
                : 'empty',
            ),
          );
        }
        const settings = node(body, 'div', undefined, 'fh-group fh-settings');
        node(settings, 'strong', t('source') + ' · ' + t('enabled'));
        const agentLabel = node(settings, 'label', undefined, 'fh-row');
        const toggle = node(agentLabel, 'input');
        toggle.type = 'checkbox';
        toggle.checked = status.agentEnabled;
        toggle.disabled = busy || (!status.configured && !status.agentEnabled);
        node(agentLabel, 'span', t('agent'));
        toggle.onchange = () => {
          const enabled = toggle.checked;
          run(async (current) => {
            await api('agent-access', 'POST', { enabled, grantId: status.grantId, spaceKey });
            if (current()) status.agentEnabled = enabled;
          });
        };
        const buttons = node(settings, 'div', undefined, 'fh-row');
        if (status.configured) action(buttons, 'relink', start);
        action(buttons, 'disconnect', async (current) => {
          const yes = await ctx.ui.confirm({ title: t('disconnectQ'), ok: t('disconnect'), danger: true });
          if (!yes || !current()) return;
          await api('xiaomi', 'DELETE', { grantId: status.grantId, spaceKey });
          if (!current()) return;
          temporary = null;
          await load(current);
          if (current()) note = 'disconnected';
        });
      } else if (status) {
        node(group, 'p', t(status.configured ? 'connectHint' : 'offline'));
        if (status.configured) action(group, 'connect', start);
      } else if (error) action(group, 'retry', load);
      if (busy) node(group, 'p', t('loading')).setAttribute('role', 'status');
    }
    const change = () => {
      epoch++;
      temporary = null;
      url = '';
      proof = '';
      signed = false;
      status = null;
      data = null;
      spaceKey = '';
      date = today();
      run(load);
    };
    const unsub = account?.subscribe?.(change),
      locale = ctx.subscribeLocale?.(draw);
    run(load);
    return () => {
      live = false;
      temporary = null;
      spaceKey = '';
      epoch++;
      unsub?.();
      locale?.();
      header?.dispose();
      body.remove();
    };
  },
});
