// A first drawing can receive one repair based on its own visual review.
// Existing-version edits, export repairs and the explicit fast mode keep
// their previous delivery flow.
function qualityRepairEligible(task) {
  return !task.direct && !!task.renderTool && task.project.drawingQuality !== 'fast'
    && ['character', 'head', 'faithful', 'expression', 'prop', 'scene'].includes(task.project.type)
    && !task.layer && !task.repair && !!task.stage.image && !task.stage.base;
}

// Whole-image tonal heuristics only apply when faithful reconstruction is
// unambiguous. They must not judge deliberate styles or extracted parts.
function referenceRedraw(task) {
  return qualityRepairEligible(task) && task.project.type !== 'expression'
    && task.stage.plan?.scope !== 'part' && !task.prompt?.trim();
}

function qualityWarning(task, diagnostics) {
  if (!referenceRedraw(task)) return '';
  const tones = diagnostics?.toneDetail;
  // Require substantial shading in the reference and a simultaneous colour
  // difference. Gradient counts alone cannot identify an unfinished drawing.
  if (!tones || !(tones.samples >= 4096 && tones.reference >= 0.15 * tones.samples
    && tones.drawing < 0.7 * tones.reference && diagnostics.meanRgbDelta >= 0.05)) return '';
  return '全图对照显示明暗层次明显减少，并伴随色差。请按原图核对轮廓、光影、材质和纹理，避免将柔和明暗简化成大块平涂。';
}

function qualityRepairReason(task, review, diagnostics) {
  if (!qualityRepairEligible(task) || task.qualityRepairs >= 1) return '';
  const warning = qualityWarning(task, diagnostics);
  if (warning) return warning;
  if (review.status !== 'needs_work') return '';
  const missing = review.checks?.missing;
  return missing?.length ? '当前稿尚缺检查或存在结构问题，请核对' + missing.join('、') + '。'
    : '上一轮复核仍有明显偏差，请针对这些差异精修一次。' + review.notes.slice(0, 600);
}

module.exports = { referenceRedraw, qualityWarning, qualityRepairReason };
