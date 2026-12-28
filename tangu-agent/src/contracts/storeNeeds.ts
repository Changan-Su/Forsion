/**
 * How people describe a need in everyday words, and the words store listings use for the same thing. Listings say
 * "flashcards" while people say "words to learn for the exam", so comparing the two texts alone finds nothing.
 *
 * Shared by the engine (offers in chat, search_marketplace) and the store's search box, and runs entirely on the
 * device: nothing the user types is sent anywhere. Rows name listing words, never plugin IDs, so new listings are
 * picked up without touching this file. To teach it a new phrasing, extend a row or add one; a need the store has no
 * listing for costs nothing.
 *
 * `says` is tested against lowercase text. Keep it to phrases that describe a job: a bare "video" or "meeting" also
 * shows up in one-off questions. A lone keyword typed into the search box goes in the `^…$` part.
 */
interface StoreNeed { says: RegExp; means: string[] }

const NEEDS: StoreNeed[] = [
  { // learning by heart
    says: /背(单词|生词|诵|书|下来|熟|会|一背|考点|概念|课文|公式)|(单词|生词|词汇|概念|知识点|考点|课文|术语).{0,40}(背|记住|记牢|记不住|考试|要考)|(要|方便|好|得|老是)背|总(是)?(记不住|忘)|(看|学|背)(了|完)就忘|隔.{0,4}天.{0,6}(考|复习)|翻面|(明天|后天|下周|下个月|过几天|马上)要?考.{0,40}(背|记)|^(单词|生词|词汇|记忆|抽认卡|记忆卡)$|\b(memori[sz]e|memori[sz]ing|vocab|vocabulary|flash ?cards?|anki)\b|\b(words|terms)\b.{0,60}\b(exam|test|quiz)\b/,
    means: ['闪卡', '单词', '记忆卡', '间隔重复', 'flashcard', 'spaced repetition', 'vocabulary'],
  },
  { // revising and practising
    says: /期末|期中|备考|考研|考证|复习|刷题|错题|练习题|出.{0,6}(题|卷子)(考|练|给我)|考考我|(一道一道|一题一题)|\b(revise|revision|study for|practice questions|quiz me)\b/,
    means: ['复习', '一次一题', '错题', '刷题', 'practice question', 'study plan'],
  },
  { // meetings
    says: /(开会|开完会|开了.{0,6}会|录完会|会议|组会|例会|周会|早会|会上|碰头|碰个头).{0,40}(整理|记录|纪要|录音|要点|总结|待办|谁|记不)|(整理|记录|总结|录).{0,16}(会议|开会|组会|例会|周会|早会)|纪要|^(会议|开会)$|\b(meeting (notes|minutes|recording|transcript)|minutes|action items)\b|\bnotes\b.{0,20}\bmeeting\b/,
    means: ['纪要', '会议', '行动项', 'meeting', 'minutes'],
  },
  { // speech to text
    says: /录音(?!棚|室|师|带)|(语音|音频|采访|访谈|讲座|网课|播客).{0,14}(转|变|整理|文字|记下)|逐字稿|听写|边听边|(一边|边)说(一边|边).{0,8}(字|翻)|同声传译|实时.{0,4}(翻译|字幕)|(电话|会议|直播|讲座).{0,20}(翻译|翻成)|\b(transcribe|transcript|transcription|speech to text|voice memos?|recordings?)\b/,
    means: ['转写', '录音', '语音转文字', 'transcri'],
  },
  { // text in pictures
    says: /(图片|截图|照片|扫描|拍的|拍下来).{0,14}(文字|的字|提取|识别|识字|打出来|抠|搜)|\bocr\b|\btext\b.{0,16}\b(images?|screenshots?|photos?|scans?)\b|\b(screenshots?|photos?|scans?)\b.{0,16}\b(text|searchable|search)\b/,
    means: ['截图', '扫描件', '图片文字', 'ocr', 'screenshot'],
  },
  { // money
    says: /记账|消费(分析|记录|统计|明细)|花销|开销|支出|收支|(钱|工资|月|天|周).{0,8}花(在|到|了|去)?(哪|多少(?!时间|功夫|精力|小时|天))|(支付宝|微信|银行|信用卡).{0,8}(账单|流水|对账)|月光族|(工资|钱).{0,8}(花光|花完|花得|不够花|不经花)|\b(expenses?|spending|bank statements?|budgeting)\b|\bmoney\b.{0,20}\b(go|goes|went|spent)\b|\bspent\b.{0,30}\b(month|week)\b/,
    means: ['账单', '收支', '记账', '开销', '支出', 'expense', 'spending', 'bank statement'],
  },
  { // articles for WeChat
    says: /公众号|推文.{0,8}(排版|格式)|发.{0,8}号上|(稿子|文章).{0,16}(排版|版面)|(排版|排一下).{0,8}推文|\bwechat (article|post|official account)s?\b/,
    means: ['公众号', 'wechat article'],
  },
  { // reports about one's own work
    says: /周报|日报|月报|述职|工作(总结|汇报|日志)|(这周|本周|这个月|这一周).{0,8}(做了|干了|完成了|忙了)|(老板|领导|组长).{0,12}(汇报|交代|交).{0,12}(这周|本周|这个月|工作)|(这周|这几天|本周|这个月).{0,6}干的(事|活)|\b(weekly|status|progress) (report|update|summary)\b|\bwhat i did (this|last) week\b/,
    means: ['周报', '工作总结', 'weekly report'],
  },
  { // reading papers
    says: /(论文|文献|pdf|讲义|课件).{0,24}(读|看|讲|划|标|圈|批注|笔记|重点|总结)|(读|看|划|圈|批注|标注).{0,10}(论文|文献|pdf|讲义|课件)|划重点|^(论文|文献)$|\b(paper|pdf)s?\b.{0,24}\b(read|highlight|annotate|summari[sz]e|notes?)\b|\b(read|reading|highlight|annotate)\b.{0,24}\b(papers?|pdfs?)\b/,
    means: ['pdf', '文献', '批注'],
  },
  { // citations
    says: /参考文献|引文|文献(管理|列表|格式|库|综述)|引用格式|\b(bibliograph(y|ies)|bibtex|citations?|reference list)\b|\b(apa|mla|gb ?\/? ?t ?7714)\b/,
    means: ['文献', '引用', 'zotero', 'citation', 'bibliography'],
  },
  { // looking something up properly
    says: /调研|(查|找|搜集|收集|搜).{0,6}资料|(要有|标|带|附上?|写明).{0,4}(出处|来源)|(查|搜).{0,40}(从哪.{0,6}来|出处|来源|依据)|\b(research)\b.{0,40}\b(on|into|about|sources?|report)\b|\bwith sources\b|\bcite (your )?sources\b/,
    means: ['检索资料', '带引注', '调研', 'research a question', 'sourced', 'cited'],
  },
  { // making videos
    says: /(做|剪|拍|生成|制作|弄).{0,18}(视频|短片|宣传片|动画|vlog)|视频.{0,4}(剪|配字幕)|剪(视频|片子)|(开场|片头|片尾).{0,4}动画|(做|弄|整).{0,16}片头|^(剪辑|视频|短片)$|\b(make|edit|cut|create|trim|produce)\b.{0,30}\b(videos?|clips?|footage)\b/,
    means: ['制作视频', '做视频', '剪辑', '演示视频', 'make videos', 'video editor', 'edit clips'],
  },
  { // tasks on a calendar
    says: /待办|任务清单|(任务|事情|安排|计划).{0,14}(日历|日程)|(日历|日程).{0,10}(任务|安排|排)|\b(to-?dos?|to-?do list|task list)\b|\btasks?\b.{0,24}\bcalendar\b/,
    means: ['待办', '清单', '任务放进日历', 'to-do', 'task list'],
  },
  { // habits and focus
    says: /打卡|(帮我|想|要).{0,8}(养成|坚持).{0,10}习惯|番茄(钟|工作法)|专注(时长|计时|记录)|\b(habit(s| tracker)?|pomodoro|focus timer)\b/,
    means: ['习惯', '番茄钟', '专注记录', 'habit', 'pomodoro'],
  },
  { // keeping things to read
    says: /稍后(再)?(读|看)|(以后|回头|有空|周末|晚点)再?(读|看)|(文章|网页|链接|帖子|视频).{0,20}(存|收藏|攒|留着)|剪藏|边看边记|(存|收藏|攒).{0,10}(文章|网页|链接|视频|帖子)|^(收藏|网页收藏)$|\bread (it )?later\b|\bsav(e|ing)\b.{0,24}\b(articles?|pages?|links?|for later)\b|\b(save|stash|keep)\b.{0,16}\b(tonight|tomorrow|weekend)\b|\bbookmarks?\b/,
    means: ['稍后阅读', '稍后读', '收藏网页', '收藏夹', 'read later', 'read-it-later', 'save pages', 'save articles'],
  },
  { // books
    says: /电子书|看书|(读|看)(完|了)?.{0,6}(一本|这本|几本|本)书|读书笔记|书.{0,6}划线|划(了|的|过).{0,8}(句子|段落)|(看|读|下)(了|一?本|完|点)?.{0,10}小说|\be-?books?\b|\bepub\b|\bbook (notes|highlights)\b/,
    means: ['电子书', '读书', 'epub', 'e-book'],
  },
  { // games played
    says: /游戏.{0,10}(时长|多久|时间|多少小时|愿望单|打折)|(玩|打)了(多久|多少(个)?小时).{0,10}游戏|\bhours?\b.{0,40}\bgames?\b|\bgames?\b.{0,24}\bhours\b|\b(playtime|hours played|game library|games? backlog)\b/,
    means: ['游戏库', '游戏时长', 'steam', 'game library', 'playtime'],
  },
  { // body data
    says: /步数|睡眠|睡了(多久|几个?(小时|钟头))|每天睡|睡得.{0,6}(怎么样|好不好|不好|少)|(运动|跑步|锻炼|健身).{0,8}(记录|数据|情况|多少)|手环|\b(step count|sleep (data|tracking|quality)|workouts?|fitness|health data)\b/,
    means: ['步数', '睡眠', '运动记录', 'step count', 'workout'],
  },
  { // mind maps
    says: /思维导图|脑图|导图|(画|理|看).{0,14}(关系|联系|脉络|串起来)|\bmind ?maps?\b/,
    means: ['思维导图', '脑图', 'mind map'],
  },
  { // typing formulas
    says: /(打|敲|写|输入|录入).{0,10}公式|公式.{0,10}(打|敲|输入|录入|太慢|麻烦)|(打|敲|输入).{0,8}(积分号|分数线|根号|矩阵|数学符号|希腊字母)|\blatex\b|\b(typ(e|ing)|writ(e|ing)|enter(ing)?)\b.{0,16}\b(equations?|formulas?)\b/,
    means: ['公式', 'latex', 'equation'],
  },
  { // journals
    says: /日记|(去年|前年|以前|那时候|这个时候|当时).{0,14}(写|记)(了|过|的|下)|\b(journal(ing)?|diary)\b/,
    means: ['日记', 'journal', 'diary'],
  },
  { // catching a thought
    says: /灵感|随手(记|写)|速记|闪念|(想法|点子|念头).{0,10}(记|存|忘|攒)|(冒出|想到).{0,12}(想法|点子|念头)|(记|存)(下|一下).{0,6}(想法|点子|念头)|\b(jot|quick notes?)\b|\bcapture\b.{0,16}\b(ideas?|thoughts?)\b/,
    means: ['速记', '灵感', '闪念', 'capture a thought', 'quick note', 'fleeting note'],
  },
  { // spacing, punctuation, typos
    says: /错别字|校对|(标点|空格|全角|半角|中英文?).{0,12}(检查|统一|改|修|混|乱|规范)|(检查|统一|修|改).{0,10}(标点|空格|错字)|\b(proofread|typos?|punctuation)\b/,
    means: ['标点', '间距', '错别字', 'punctuation', 'typo'],
  },
  { // editing tables
    says: /表格?.{0,14}(加一?(行|列)|插(入)?一?(行|列)|删(掉)?.{0,3}(行|列)|排序|挪|对齐)|(行|列).{0,6}(挪|移|换).{0,8}表|\b(add|insert|mov|delet|sort)(e|ing)?\b.{0,20}\b(rows?|columns?)\b/,
    means: ['增删行列', '表格的行列', '表格里', 'table rows', 'markdown table'],
  },
  { // notebooks that run code
    says: /\bipynb\b|\bjupyter\b|(跑|运行|打开).{0,8}notebook|\brun\b.{0,16}\bnotebooks?\b/,
    means: ['jupyter', 'ipynb'],
  },
  { // templates for notes
    says: /笔记.{0,10}模板|模板.{0,10}笔记|(固定|同样|一样|统一)的?(格式|结构|框架).{0,12}(笔记|新建|每次|每天|每篇)|(每次|每天|每篇).{0,20}(固定|同样|一样|统一)的?(格式|结构|框架)|^模板$|\bnote templates?\b|\bsame (format|structure|layout)\b.{0,20}\b(every|each)\b/,
    means: ['模板', 'template'],
  },
  { // working as a group
    says: /看板|(团队|组员|同事|小组|队友|我们组|我们几个).{0,16}(进度|分工|协作|同步|各自|共享)|(进度|分工).{0,10}(团队|组员|同事|小组|队友)|\bkanban\b|\b(team|group)\b.{0,24}\b(progress|board|who does what)\b/,
    means: ['看板', '团队', 'kanban', 'project board', 'team'],
  },
  { // repositories
    says: /星标|\b(github|gitlab|repos?|repositor(y|ies))\b.{0,24}(issue|pull request|star|收藏|整理)|(收藏|整理).{0,10}\b(github|repos?)\b|仓库.{0,8}(收藏|星)|\bstarred\b/,
    means: ['github', '星标', 'starred'],
  },
  { // old chats from another assistant
    says: /(deepseek|chatgpt|豆包|kimi|之前|以前|旧).{0,12}(聊天记录|对话|聊的).{0,16}(导|搬|挪|接着|继续|转)|(导入|搬|迁移).{0,16}(聊天记录|对话)|\b(import|move|bring)\b.{0,30}\b(chats?|conversations?|chat history)\b/,
    means: ['旧对话', '聊天记录', 'chat history', 'old chats', 'chat export'],
  },
  { // tidying the vault
    says: /(双链|链接|标签).{0,14}(失效|坏了|断了|空的|重复|乱|打不开|意思一样)|(整理|清理).{0,6}(笔记库|标签|知识库)|(笔记库|知识库).{0,8}(乱|整理|清理)|\b(broken|dead) links?\b|\bduplicate tags?\b/,
    means: ['失效双链', '重复标签', '坏链', 'broken link', 'duplicate tag'],
  },
  { // help while writing
    says: /续写|(写|卡).{0,6}(不下去|卡住|没思路)|自动补全|\b(autocomplete|copilot|writer'?s block)\b|\bfinish\b.{0,10}\bsentences?\b/,
    means: ['续写', 'autocomplete', 'writing suggestion'],
  },
  { // where the day went
    says: /时间.{0,10}(花在|花到|花哪|去哪|耗在|怎么用)|屏幕(使用)?时间|时间统计|统计.{0,4}时间|(在|对着).{0,6}电脑.{0,12}(多久|多长时间|干了什么|时间)|\bscreen time\b|\btrack(ing)?\b.{0,16}\bmy time\b|\bwhere\b.{0,16}\btime (goes|went)\b/,
    means: ['窗口记录', '使用时长', 'time track', 'window focus', 'activitywatch'],
  },
];

/** The needs a text speaks of, in table order; empty for most messages. */
export const storeNeedsOf = (text: string): string[][] => {
  const said = text.slice(0, 2000).toLowerCase().trim();
  return said ? NEEDS.filter((n) => n.says.test(said)).map((n) => n.means) : [];
};

/** A listing word inside a text. Latin words must start where a word starts ("ocr" is not in "mediocre"); endings are free. */
const mentions = (text: string, word: string): boolean => {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (!/^[a-z]/.test(word) || !/[a-z0-9]/.test(text[at - 1] ?? '')) return true;
  }
  return false;
};

interface Listing { name?: unknown; summary?: unknown; tags?: unknown; storefront?: unknown }

/**
 * How well a store entry serves those needs: 0 = not at all, 1 or more = its name, tags or one-line purpose says so,
 * below 1 = only the longer summary does. Entries without a one-line purpose are judged by their summary.
 */
export function storeNeedScore(entry: Listing, needs: string[][]): number {
  if (!needs.length) return 0;
  const line = entry.storefront as { zh?: unknown; en?: unknown } | null | undefined;
  const text = (parts: unknown[]): string => parts.filter((v): v is string => typeof v === 'string').join(' \n ').toLowerCase();
  const purpose = text([line?.zh, line?.en]).trim();
  const summary = text([entry.summary]);
  const clear = text([entry.name, purpose, purpose ? '' : summary, ...(Array.isArray(entry.tags) ? entry.tags : [])]);
  let best = 0;
  for (const means of needs) {
    const hits = means.filter((w) => mentions(clear, w)).length;
    best = Math.max(best, hits ? 1 + (hits - 1) * 0.1 : means.some((w) => mentions(summary, w)) ? 0.5 : 0);
  }
  return best;
}
