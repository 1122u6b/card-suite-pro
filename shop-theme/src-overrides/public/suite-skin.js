// NovaPass Suite 运行时皮肤与商业授权配置（装机或热换皮时由云控面板自动生成覆盖，无需重新编译前端）
window.__SUITE_CONFIG__ = window.__SUITE_CONFIG__ || {
  edition: 'emerald', // emerald(翡翠鎏金) | cobalt(冰川曜石) | celadon(青瓷云母) | bronze(黑金香槟)
  forceClassic: true,
  redeemUrl: '',
  requireLicense: false,
  publicKeyDerB64: '',
  license: null,
};
try {
  var ed = (window.__SUITE_CONFIG__ && window.__SUITE_CONFIG__.edition) || 'emerald';
  document.documentElement.setAttribute('data-edition', ed);
} catch (e) {}
