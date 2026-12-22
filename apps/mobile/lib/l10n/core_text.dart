import 'package:neko_mobile/l10n/app_localizations.dart';

/// core 经投影下发的固定英文串，在显示时映射为当前语言；未匹配时原样返回。
/// 模板由共享夹具 packages/core/test/fixtures/core-ui-strings.json 钉住（见 core_text_test.dart）。
final RegExp _runningPattern = RegExp(r'^Running (.+)\.\.\.$');
final RegExp _retryingPattern = RegExp(r'^Retrying \(attempt (\d+)\)\.\.\.$');

/// 运行状态：`Thinking...`、`Running <tool>...`、`Retrying (attempt N)...`。
String localizeStatus(AppLocalizations l10n, String text) {
  if (text == 'Thinking...') return l10n.statusThinking;
  final running = _runningPattern.firstMatch(text);
  if (running != null) return l10n.statusRunning(running.group(1)!);
  final retrying = _retryingPattern.firstMatch(text);
  if (retrying != null) {
    final attempt = int.tryParse(retrying.group(1)!);
    if (attempt != null) return l10n.statusRetrying(attempt);
  }
  return text;
}

/// 系统行：`[context compacted]`、`[new context]`。
String localizeSystemRow(AppLocalizations l10n, String text) => switch (text) {
  '[context compacted]' => l10n.systemContextCompacted,
  '[new context]' => l10n.systemNewContext,
  _ => text,
};

final RegExp _answerErrorPattern = RegExp(r'^Error: ([\s\S]*)$');

/// 工具卡与回答末尾的补充说明：未执行、停止、截断、出错。
String localizeToolNote(AppLocalizations l10n, String text) {
  switch (text) {
    case 'Not run: response interrupted.':
      return l10n.toolNoteNotRun;
    case 'Stopped.':
      return l10n.answerNoteStopped;
    case 'Response truncated before completion.':
      return l10n.answerNoteTruncated;
  }
  final failed = _answerErrorPattern.firstMatch(text);
  return failed == null ? text : l10n.answerNoteError(failed.group(1)!);
}

final RegExp _providerDisabledPattern = RegExp(
  r'^PROVIDER_DISABLED: (.+?) is not enabled\.',
);
final RegExp _providerKeyPattern = RegExp(
  r'^PROVIDER_KEY_REQUIRED: Configure an? (.+) API key in /login or Web settings\.$',
);
final RegExp _providerLoginPattern = RegExp(
  r'^PROVIDER_KEY_REQUIRED: Sign in or select an API key for (.+) in /login or Web settings\.$',
);
final RegExp _providerNotFoundPattern = RegExp(
  r'^PROVIDER_NOT_FOUND: (.+) is no longer configured\. Switch model in /model or Web settings\.$',
);

/// 带错误码前缀的错误正文，按错误码映射；provider 名按原文保留。
String localizeCoreError(AppLocalizations l10n, String text) {
  if (text.startsWith('PROVIDER_DISABLED:')) {
    final match = _providerDisabledPattern.firstMatch(text);
    if (match != null) return l10n.errorProviderDisabled(match.group(1)!);
  } else if (text.startsWith('PROVIDER_KEY_REQUIRED:')) {
    final login = _providerLoginPattern.firstMatch(text);
    if (login != null) return l10n.errorProviderLoginRequired(login.group(1)!);
    final match = _providerKeyPattern.firstMatch(text);
    if (match != null) return l10n.errorProviderKeyRequired(match.group(1)!);
  } else if (text.startsWith('PROVIDER_NOT_FOUND:')) {
    final match = _providerNotFoundPattern.firstMatch(text);
    if (match != null) return l10n.errorProviderNotFound(match.group(1)!);
  } else if (text.startsWith('PLAN_BUSY:')) {
    return l10n.errorPlanBusy;
  } else if (text.startsWith('CONTINUE_BUSY:')) {
    return l10n.errorContinueBusy;
  } else if (text.startsWith('CONTINUE_UNAVAILABLE:')) {
    return l10n.errorContinueUnavailable;
  }
  return text;
}

/// 运行失败原因代码 → 当前语言；较新 Pi 新增的原因按代码原样显示。
String localizeRunFailure(AppLocalizations l10n, String reason) =>
    switch (reason) {
      'model_error' => l10n.runFailureReasonModelError,
      'no_model' => l10n.runFailureReasonNoModel,
      'aborted' => l10n.runFailureReasonAborted,
      'reset' => l10n.runFailureReasonReset,
      'faulted' => l10n.runFailureReasonFaulted,
      'orphaned' => l10n.runFailureReasonOrphaned,
      'interrupted' => l10n.runFailureReasonInterrupted,
      'restart_limit' => l10n.runFailureReasonRestartLimit,
      'nothing_to_answer' => l10n.runFailureReasonNothingToAnswer,
      'turn_limit' => l10n.runFailureReasonTurnLimit,
      _ => reason,
    };
