/** Curated titles, shared by the form, API and delegation. No random draws on reads. */
const songs = `青玉案 定风波 如梦令 风入松 清平乐 鹊桥仙 满庭芳 一剪梅 望海潮 少年游
踏莎行 蝶恋花 雨霖铃 江城子 沁园春 念奴娇 水调歌头 菩萨蛮 采桑子 声声慢
西江月 点绛唇 醉花阴 齐天乐 暗香 疏影 兰陵王 永遇乐 玉楼春 诉衷情
虞美人 渔家傲 鹧鸪天 破阵子 贺新郎 木兰花慢 浪淘沙 洞仙歌 解语花 苏幕遮
扬州慢 摸鱼儿 水龙吟 洞庭春色 忆江南 满江红 好事近 生查子 惜分飞 画堂春
南歌子 谒金门 满园春 千秋岁 踏青游 忆秦娥 天仙子 南乡子 霜天晓角 青房并蒂莲
小重山 人月圆 唐多令 更漏子 青门引 瑞鹤仙 解连环 阳关曲 减字木兰花 长相思
八声甘州 蓦山溪 河满子 江南春 钗头凤 花犯 朝中措 淡黄柳 夜游宫 玉蝴蝶
祝英台近 绮罗香 拜星月慢 忆旧游 一萼红 月下笛 玲珑四犯 法曲献仙音 绕佛阁 夜合花
醉蓬莱 碧牡丹 琐窗寒 玉漏迟 风流子 南浦 桂枝香 双双燕 东风第一枝 燕山亭`.split(/\s+/)
const tunes = `天净沙 山坡羊 水仙子 折桂令 清江引 沉醉东风 驻马听 朝天子 小桃红 四块玉
雁儿落 得胜令 红绣鞋 殿前欢 寿阳曲 夜行船 普天乐 一枝花 寄生草 庆东原
醉太平 叨叨令 金字经 白鹤子 醉高歌 喜春来 梧叶儿 翠裙腰 塞鸿秋 一半儿
卖花声 醉中天 感皇恩 采茶歌 金盏儿 迎仙客 上小楼 寨儿令 快活三 十二月
尧民歌 耍孩儿 六幺序 粉蝶儿 醉春风 石榴花 斗鹌鹑 红芍药 村里迓鼓 元和令
游四门 胜葫芦 后庭花 柳叶儿 青哥儿 赏花时 端正好 滚绣球 倘秀才 醉扶归
脱布衫 小梁州 呆骨朵 伴读书 笑和尚 鲍老儿 双鸳鸯 玉交枝 庆宣和 拨不断
步步娇 碧玉箫 大德歌 月照庭 挂玉钩 沽美酒 太平令 川拨棹 新水令 乔牌儿`.split(/\s+/)
const forms = 'Nocturne Sonata Prelude Rondo Etude Ballade Fantasia Caprice Elegy Minuet Serenade Waltz Mazurka Toccata Fugue Canon Symphony Overture Concerto Intermezzo Impromptu Cantata Sonatina Suite Partita Madrigal Rhapsody Lullaby Romance Barcarolle Polonaise Chaconne Scherzo Passacaglia Aubade Pastorale Berceuse Gavotte Invention Allemande Gigue Sarabande Courante Anthem Chorale Cavatina'.split(' ')
const terms = 'Allegro Adagio Andante Legato Staccato Forte Piano Largo Presto Vivace Cantabile Dolce Rubato Coda Tempo Cadence Trill Octave Accent Tremolo Solo Tutti Duet Arco Lento Mezzo Ritmo Pizzicato Ostinato Cadenza Glissando Arietta Fermata Brio Echo DaCapo Moderato Sostenuto Allegretto Espressivo Grazioso'.split(' ')

export type NameEntry = { slug?: string; name?: string; nameEn?: string; nameZh?: string }
function choose(pool: string[], taken: Set<string>): string {
  const start = Math.floor(Math.random() * pool.length)
  for (let suffix = 1; ; suffix++) {
    for (let i = 0; i < pool.length; i++) {
      const value = pool[(start + i) % pool.length] + (suffix === 1 ? '' : '-' + suffix)
      if (!taken.has(value.toLowerCase())) return value
    }
  }
}

export function suggestAgentName(roster: readonly NameEntry[]) {
  const taken = new Set(roster.flatMap(a => [a.slug, a.name, a.nameEn, a.nameZh].map(s => s?.trim().toLowerCase() || '')))
  const nameEn = choose(forms, taken)
  return { nameEn, nameZh: choose(songs, taken), slug: nameEn.toLowerCase() }
}

export function suggestDelegateName(english: boolean, used: readonly string[]) {
  return choose(english ? terms : tunes, new Set(used.map(n => n.toLowerCase())))
}
