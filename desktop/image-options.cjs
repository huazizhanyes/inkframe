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

module.exports = { imageOptions, optionsIn, withImageOption, preserveImageOptions };
