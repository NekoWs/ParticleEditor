// 「教程」面板的章节目录与正文结构。正文文字全部走 i18n（guide.*），这里只放结构。
// 本期写完第 1、2、7 章；第 3-6 章先留标题占位。

export const GUIDE_VIDEO_URLS = {};   // 章 id → 视频地址（录好后填，空着显示占位）

export const GUIDE_CHAPTERS = [
  {
    id: 'quickstart',
    title: 'guide.ch.quickstart',
    blocks: [
      { k: 'guide.qs.p1' },
      { ul: ['guide.qs.li1', 'guide.qs.li2', 'guide.qs.li3', 'guide.qs.li4'] },
      { h: 'guide.qs.h.view' },
      { k: 'guide.qs.p2' },
      { h: 'guide.qs.h.first' },
      { k: 'guide.qs.p3' },
      { note: 'guide.qs.note.tl' },
      { k: 'guide.qs.p4' },
    ],
  },
  {
    id: 'traps',
    title: 'guide.ch.traps',
    blocks: [
      { k: 'guide.tr.intro' },
      { note: 'guide.tr.warn' },

      { h4: 'guide.tr.h.base' },
      { pair: ['guide.tr.sym.base', 'guide.tr.rule.base'] },
      { fig: 'basevskf' },
      { ul: ['guide.tr.li.base1', 'guide.tr.li.base2', 'guide.tr.li.base3'] },

      { h4: 'guide.tr.h.diamond' },
      { pair: ['guide.tr.sym.diamond', 'guide.tr.rule.diamond'] },
      { fig: 'diamond' },
      { ul: ['guide.tr.li.dia1', 'guide.tr.li.dia2'] },

      { h4: 'guide.tr.h.addkf' },
      { pair: ['guide.tr.sym.addkf', 'guide.tr.rule.addkf'] },
      { fig: 'rows' },

      { h4: 'guide.tr.h.setop' },
      { pair: ['guide.tr.sym.setop', 'guide.tr.rule.setop'] },
      { fig: 'setop' },

      { h4: 'guide.tr.h.gscale' },
      { pair: ['guide.tr.sym.gscale', 'guide.tr.rule.gscale'] },
      { fig: 'groupscale' },

      { h4: 'guide.tr.h.sclxy' },
      { pair: ['guide.tr.sym.sclxy', 'guide.tr.rule.sclxy'] },
      { fig: 'sclxy' },

      { h4: 'guide.tr.h.easing' },
      { pair: ['guide.tr.sym.easing', 'guide.tr.rule.easing'] },

      { h4: 'guide.tr.h.var' },
      { pair: ['guide.tr.sym.var', 'guide.tr.rule.var'] },

      { h4: 'guide.tr.h.preset' },
      { pair: ['guide.tr.sym.preset', 'guide.tr.rule.preset'] },
      { ul: ['guide.tr.li.pre1', 'guide.tr.li.pre2'] },

      { h4: 'guide.tr.h.text' },
      { pair: ['guide.tr.sym.text', 'guide.tr.rule.text'] },

      { h4: 'guide.tr.h.derived' },
      { pair: ['guide.tr.sym.derived', 'guide.tr.rule.derived'] },

      { h4: 'guide.tr.h.space' },
      { k: 'guide.tr.p.space' },
      { note: 'guide.tr.note.space' },
    ],
  },
  { id: 'timeline', title: 'guide.ch.timeline', pending: true },
  { id: 'objects', title: 'guide.ch.objects', pending: true },
  { id: 'look', title: 'guide.ch.look', pending: true },
  { id: 'extras', title: 'guide.ch.extras', pending: true },
  { id: 'props', title: 'guide.ch.props', props: true },
];
