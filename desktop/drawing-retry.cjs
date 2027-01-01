// Codex can wrap a permanent HTTP response in httpConnectionFailed.
// Do not infer a status from unrelated numbers in a path or a request ID.
function drawingHttpStatus(message = '') {
  const match = /(?:HTTP(?:\/[\d.]+)?\s+|接口返回\s*|(?:unexpected\s+)?status(?:\s+code)?\s*[:=]?\s*|["'](?:httpStatusCode|http_status_code|statusCode|status)["']\s*:\s*["']?|^\s*)([45]\d\d)(?=\s|$|[,:}"'])/i.exec(message);
  return match ? Number(match[1]) : undefined;
}

const retryDelays = [1500, 4000, 10000];
const legacyDelays = [...retryDelays, 30000, 60000];
function retrySchedule(direct) {
  return direct ? legacyDelays : retryDelays;
}

function drawingFailure(message = '') {
  // Relay pools sometimes include an individual upstream account's auth or
  // quota error in a service-unavailable response. Respect the outer status.
  const status = drawingHttpStatus(message);
  if (status >= 500 && ![501, 505].includes(status)) return 'temporary';
  if (status === 413 || /(?:request|payload|entity|content|body)[_ -](?:entity[_ -]|body[_ -])?too[_ -]large|maximum context length|context[_ -](?:length[_ -]exceeded|window[_ -]exceeded)|contextWindowExceeded|请求(?:体|内容)?过大|上下文(?:长度)?超限/i.test(message)) return 'oversize';
  if (status === 401) return 'credentials';
  if (status === 402 || /insufficient[_ ](?:quota|balance|credits)|quota|usage[_ ]?limit|sessionBudgetExceeded|billing[_ ]hard[_ ]limit|credits? (?:exhausted|required)|balance (?:exhausted|insufficient)|out of credits|insufficient user credits|not enough (?:credits|balance)|token limit reached|额度|余额|欠费/i.test(message)) return 'quota';
  if (status === 403 || /unauthori[sz]ed|invalid[_ ]api[_ ]key|authentication failed/i.test(message)) return 'credentials';
  if (/upstream service temporarily unavailable|no (?:available|healthy) (?:upstream|accounts?)|no accounts? available|upstream_error|server_error|service_unavailable|overloaded|无可用(?:的)?(?:账号|账户|渠道)|上游.{0,16}(?:不可用|断开)/i.test(message)) return 'temporary';
  if (status && ![408, 425, 429].includes(status)) return 'other';
  if (status) return 'temporary';
  if (/连接提前结束|fetch failed|terminated|UND_ERR_|econnrefused|eai_again|ehostunreach/i.test(message)) return 'temporary';
  if (/\b(?:408|429|500|502|503|504)\b|rate[_ ]?limit|too many requests|stream (?:disconnected|ended|closed)|responseStreamDisconnected|responseStreamConnectionFailed|httpConnectionFailed|responseTooManyFailedAttempts|serverOverloaded|internalServerError|premature close|network|disconnect|timed?\s*out|timeout|connection (?:reset|refused|closed|lost)|econnreset|etimedout|enotfound|Codex 已退出|断流|超时|断网/i.test(message)) return 'temporary';
  return 'other';
}

function finalDrawingError(terminal, notified) {
  if (!terminal) return notified;
  if (!notified || notified === terminal || terminal.includes(notified)) return terminal;
  return [terminal, notified].join(' · ');
}

function terminalDrawingError(message) {
  const reason = drawingFailure(message);
  return ['quota', 'credentials', 'oversize'].includes(reason) || reason === 'other' && !!drawingHttpStatus(message);
}

module.exports = { drawingFailure, drawingHttpStatus, terminalDrawingError, retrySchedule, finalDrawingError };
