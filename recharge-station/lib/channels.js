'use strict';
// 标准商业通道路由表：ZovoCard 直充 + SheerID 学生认证通道
const cfg = require('./config');
const direct = require('./direct');
const sheerid = require('./sheerid');

const zovoChannel = {
  name: 'zovo',
  label: 'ZovoCard 直充',
  configured: () => !!cfg.ZOVO_APP_SECRET,
  disabled: () => null,
  supports: (plan) => plan !== 'gemini_student',
  create: (job, credential, ctx) => direct.live.create(job, credential, ctx),
  poll: (job) => direct.live.poll(job),
};

const ALL = { zovo: zovoChannel, sheerid: sheerid.channel };

const OPTIONS = {
  gpt: ['zovo'],
  grok: ['zovo'],
  claude: ['zovo'],
  gemini: ['sheerid'],
};

const NAMES = Object.fromEntries(Object.values(ALL).map((c) => [c.name, c.label]));

module.exports = {
  ALL,
  OPTIONS,
  NAMES,
  get: (name) => ALL[name] || zovoChannel,
};
