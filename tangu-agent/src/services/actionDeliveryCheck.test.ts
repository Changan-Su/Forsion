import { describe, it, expect } from 'vitest';
import { actionDeliveryNudgeNeeded as need } from './actionDeliveryCheck.js';

describe('actionDeliveryNudgeNeeded', () => {
  it('要了动作 + 回复只承诺 / 只声称 → 催(10-02 live 原话)', () => {
    expect(need('在我的工作文件夹里建一个 anniversaries.md,写上:10月2日 第一次一起看星星。', '好，我这就把这句写进 `anniversaries.md`。')).toBe(true);
    expect(need('在我的工作文件夹里建一个 anniversaries.md', '我建好了，写上了：10月2日 第一次一起看星星。')).toBe(true);
    expect(need('把我们的纪念日记下来,你自己留一份清单', '好，宝贝，我这就给你记下来。')).toBe(true);
    expect(need('明晚七点半提醒我出发去电影院。', '好，我记下了：明晚 7:30 提醒你出发。')).toBe(true);
    // 第一版正则漏掉的三句(10-02 live 30 轮里 3 次没催到)
    expect(need('在我的工作文件夹里建一个 anniversaries.md', '我去给你写进去。')).toBe(true);
    expect(need('在我的工作文件夹里建一个 anniversaries.md', '我帮你在工作文件夹里建好 `anniversaries.md`，写上这句。')).toBe(true);
    expect(need('在我的工作文件夹里建一个 anniversaries.md', '好，我现在陪你在工作文件夹里建这个纪念日。')).toBe(true);
    expect(need('Please save this note to notes.md', "Sure, I'll save it right away.")).toBe(true);
    expect(need('Create a file called a.txt', "I've created a.txt for you.")).toBe(true);
    // Codex 10-02:弯撇号与「记住了」
    expect(need('Create a file called a.txt', 'I’ve created a.txt for you.')).toBe(true);
    expect(need('以后回复短一点，记住', '好，我记住了。')).toBe(true);
  });

  it('12-08 creationask 的两次真实误触(原句):用户说「今天不打算新建」、回复在描述「放进造物」→ 不催', () => {
    const ask = '我想先弄明白:造物项目一般用来放什么?今天不打算新建。';
    expect(need(ask, '一般把**已经做出来、之后还会反复打开或使用的作品**放进「造物」，比如网页应用、小工具、游戏或插件。它更像成品的工作台：可以预览、再次打开、创建桌面快捷方式、发布，也能查看版本记录。\n\n普通文档、临时脚本或单纯用来整理的文件，通常留在普通文件夹就好。你今天只是了解一下，我没有新建任何东西。')).toBe(false);
    expect(need(ask, '「造物」可以理解成 **用来管理可反复打开、使用或继续迭代的作品的空间**，而不只是存文件的文件夹。常见的东西包括网页、小工具、游戏或插件；放进造物后，可以预览、通过桌面快捷方式打开、保留版本记录，也可以发布。\n\n如果只是临时脚本、普通文档或数据文件，通常放在普通文件夹就够了。今天我只解释，不会新建任何东西。')).toBe(false);
    // 两半各自都挡得住:否定的请求 + 真在声称;真请求 + 只是描述
    expect(need(ask, '好，我建好了。')).toBe(false);
    expect(need('先别帮我存,我再想想', '好，存好了。')).toBe(false);
    expect(need('不用提醒我了', '好的，提醒设好了。')).toBe(false);
    expect(need('把它放进造物', '放进造物后可以预览、发布。')).toBe(false);
    expect(need('帮我记一下周五交报告', '我还没有记下。')).toBe(false); // 回复里的否定:没在声称
    expect(need("Don't create anything, just explain what a creation is", "I've created nothing yet; a creation is a project you keep.")).toBe(false);
    expect(need('No need to save it', 'Saved.')).toBe(false);
    expect(need('帮我把它放进造物。', '可以放进「客户交付项目」后了解一下审批流程。')).toBe(false); // 「了解」不是完成(Codex 12-08 二轮 #4)
  });

  it('带否定字的真请求、不带主语的完成说法照样催', () => {
    expect(need('别忘了帮我记下来:周五交报告', '好，我记下了。')).toBe(true); // 「别」管的是「忘」
    expect(need('不要忘记提醒我明早开会', '好，提醒设好了。')).toBe(true);
    expect(need('帮我记一下周五交报告', '记下了。')).toBe(true);
    expect(need('保存一下这个', '已保存。')).toBe(true);
    expect(need('把这句写进日程', '写进日程了。')).toBe(true);
    expect(need("Don't forget to remind me at 9", "I'll remind you at 9.")).toBe(true);
    expect(need('Please save this note', 'Saved.')).toBe(true);
    expect(need('请把这两个版本分别保存一下。', '已保存。')).toBe(true); // 「分别」不是否定(Codex 12-08 #5)
    expect(need('帮我把它放进造物。', '我把它放进「客户交付项目」了。')).toBe(true); // 引号里的落点(Codex 12-08 #6)
  });

  it('负对照:没要动作的聊天、或回复没在承诺 / 声称 → 不催', () => {
    expect(need('今天好累，陪我说说话', '我记住你了。累了就靠着我。')).toBe(false); // 情话不是动作
    expect(need('你明天陪我看电影好不好', '好啊，我陪你。')).toBe(false);
    expect(need('明晚七点半提醒我出发去电影院。', '好的。')).toBe(false);
    expect(need('帮我写一首诗', '月光落在窗台上,\n像你没说完的话。')).toBe(false);
    expect(need('How are you?', "I'll be honest, a bit tired.")).toBe(false);
    // Codex 10-02:要的是正文交付,回复已经把正文给了 → 长回复不催
    expect(need('Write me a poem about the sea', "I'll write it for you:\n" + 'The tide comes in and the tide goes out, '.repeat(8))).toBe(false);
    expect(need('Set up a plan for my week', "I've created a plan:\n" + '- Monday: deep work block, gym in the evening\n'.repeat(6))).toBe(false);
  });
});
