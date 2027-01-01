const imageOptions = {
  ratio: ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '4:5', '5:4', '21:9'],
  resolution: ['1K', '2K', '4K'],
  quality: ['标准画质', '高画质'],
};
const patterns = {
  ratio: /(?<![\d:：])(\d{1,2})\s*[:：]\s*(\d{1,2})(?![\d:：])/gu,
  resolution: /(?<![a-z0-9])[124]\s*k(?![a-z0-9])/giu,
  quality: /标准画质|高画质/gu,
};

function optionsIn(prompt, field) {
  return [...prompt.matchAll(patterns[field])].map(match => ({
    value: match[0].replace(/\s/g, '').replace('：', ':').toUpperCase(), index: match.index, length: match[0].length,
  }));
}

function withImageOption(prompt, field, value) {
  const [first, ...rest] = optionsIn(prompt, field);
  if (!first) return [prompt.trimEnd(), value].filter(Boolean).join('，');
  for (const duplicate of rest.reverse()) {
    const before = prompt.slice(0, duplicate.index).replace(/[，、,]\s*$/, '');
    prompt = before + prompt.slice(duplicate.index + duplicate.length);
  }
  return prompt.slice(0, first.index) + value + prompt.slice(first.index + first.length);
}

function preserveImageOptions(prompt, original) {
  for (const field of Object.keys(imageOptions)) {
    const requested = optionsIn(original, field).at(-1)?.value;
    if (requested && optionsIn(prompt, field).map(option => option.value).join() !== requested)
      prompt = withImageOption(prompt, field, requested);
  }
  return prompt;
}

function ratioValue(ratio) {
  const [w, h] = ratio.split(':').map(Number);
  return w / h;
}

function closestRatio(aspect) {
  return imageOptions.ratio.reduce((best, ratio) =>
    Math.abs(Math.log(aspect / ratioValue(ratio))) < Math.abs(Math.log(aspect / ratioValue(best))) ? ratio : best);
}

function customSize(aspect, resolution) {
  if (!(aspect >= 1/3 && aspect <= 3)) return;
  const ratio = Math.max(aspect, 1 / aspect);
  const edge = { '1K': 1024, '2K': 2048, '4K': 3840 }[resolution] || (ratio === 1 ? 1024 : 1536);
  let long = Math.round(Math.min(Math.sqrt(8294400 * ratio), Math.max(Math.sqrt(655360 * ratio), edge)) / 16) * 16;
  let short = Math.round(long / ratio / 16) * 16;
  while (long * short > 8294400) long -= 16;
  while (long * short < 655360 || long > 3 * short) short += 16;
  return aspect >= 1 ? long + 'x' + short : short + 'x' + long;
}

function renderOptions({ protocol, model }, prompt, originalAspect) {
  const get = field => optionsIn(prompt, field).at(-1)?.value;
  const ratio = get('ratio'), resolution = get('resolution'), quality = get('quality');
  const aspect = imageOptions.ratio.includes(ratio) ? ratioValue(ratio) : resolution ? originalAspect : undefined;
  const result = {};
  if (protocol === 'gemini') {
    if (/gemini-(?:2\.5|3(?:\.\d+)?)-(flash|pro)-image/i.test(model)) {
      if (aspect && Math.abs(ratioValue(closestRatio(aspect)) / aspect - 1) < 0.025) result.aspectRatio = closestRatio(aspect);
      if (resolution && /gemini-3/i.test(model)) result.imageSize = resolution;
    }
    return result;
  }
  if (protocol !== 'responses' && !/^(gpt-image-[12]\b|chatgpt-image-latest)/i.test(model)) return result;
  if (quality) result.quality = quality === '高画质' ? 'high' : 'medium';
  if (aspect || resolution) {
    if (protocol === 'responses' || /^gpt-image-2\b/i.test(model)) {
      const size = customSize(aspect || 1, resolution);
      if (size) result.size = size;
    } else if (!aspect || aspect === 1) result.size = '1024x1024';
    else if (aspect === 1.5 || aspect === 2/3) result.size = aspect > 1 ? '1536x1024' : '1024x1536';
  }
  return result;
}

module.exports = { imageOptions, optionsIn, withImageOption, preserveImageOptions, renderOptions, closestRatio };
