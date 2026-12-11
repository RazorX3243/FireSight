window.FS = window.FS || {};

(() => {
  const cache = new Map();
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  }

  function toRgb(css) {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  }

  const hex = ([r, g, b]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

  FS.cssVar = cssVar;
  FS.rgb = (name) => {
    if (!cache.has(name)) cache.set(name, toRgb(cssVar(name) || "#000"));
    return cache.get(name);
  };
  FS.color = (name) => hex(FS.rgb(name));
  FS.rgba = (name, a) => { const [r, g, b] = FS.rgb(name); return `rgba(${r},${g},${b},${a})`; };

  FS.STORY_STAGES = ["alive", "drought", "fire", "ash", "regrow"];
  FS.storyStage = (stage) => ({
    sky: FS.color(`story-${stage}-sky`),
    ground: FS.color(`story-${stage}-ground`),
    light: FS.color(`story-${stage}-light`),
  });

  if (typeof FRP_CLASSES !== "undefined") FRP_CLASSES.forEach((c, i) => { c.color = FS.color(`fire-${i + 1}`); });
})();

function applyRiskTokens() {
  RISK_LEVELS.forEach((l, i) => { l.color = FS.color(`risk-${i + 1}`); });
  RISK_GRADIENT_STOPS.splice(0, RISK_GRADIENT_STOPS.length,
    ...RISK_LEVELS.map((l) => [l.min, l.color]), [100, RISK_LEVELS[RISK_LEVELS.length - 1].color]);
}
