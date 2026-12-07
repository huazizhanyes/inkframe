const effortLabels = { low: '低', medium: '中', high: '高', xhigh: '极高' };
const defaultEffort = 'high';

function modelEfforts(model) {
  const advertised = model?.efforts;
  return advertised?.length
    ? Object.keys(effortLabels).filter(effort => advertised.includes(effort))
    : [defaultEffort];
}

module.exports = { effortLabels, defaultEffort, modelEfforts };
