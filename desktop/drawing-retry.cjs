function drawingFailure(message = '') {
  if (/\b402\b|insufficient[_ ](?:quota|balance|credits)|quota|usage[_ ]?limit|sessionBudgetExceeded|billing[_ ]hard[_ ]limit|credits? (?:exhausted|required)|balance (?:exhausted|insufficient)|out of credits|insufficient user credits|not enough (?:credits|balance)|token limit reached|额度|余额|欠费/i.test(message)) return 'quota';
  if (/\b(?:401|403)\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|authentication failed/i.test(message)) return 'credentials';
  if (/upstream service temporarily unavailable/i.test(message)) return 'temporary';
  if (/\b(?:408|429|500|502|503|504)\b|rate[_ ]?limit|too many requests|stream (?:disconnected|ended|closed)|responseStreamDisconnected|responseStreamConnectionFailed|httpConnectionFailed|responseTooManyFailedAttempts|serverOverloaded|internalServerError|premature close|network|disconnect|timed?\s*out|timeout|connection (?:reset|refused|closed|lost)|econnreset|etimedout|enotfound|Codex 已退出|断流|超时|断网/i.test(message)) return 'temporary';
  return 'other';
}

function finalDrawingError(terminal, notified) {
  if (!terminal) return notified;
  if (!notified || notified === terminal || terminal.includes(notified)) return terminal;
  return [terminal, notified].join(' · ');
}

module.exports = { drawingFailure, finalDrawingError };
