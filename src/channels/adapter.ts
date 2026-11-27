export type BotCommand =
  | { command: "help" | "status" | "list" }
  | { command: "history"; limit: number }
  | { command: "run"; preset: string }
  | { command: "cancel"; id: string };

export interface InlineActionButton {
  text: string;
  callbackData: string;
}

export type IncomingAction =
  | { kind: "approval"; id: string; approved: boolean; note: string | null }
  | { kind: "answer"; id: string; answer: string }
  | { kind: "reply"; replyToMessageId: string; text: string }
  | { kind: "free_text"; text: string }
  | ({ kind: "command" } & BotCommand);

export interface ChannelAdapter {
  readonly name: string;
  sendNotification(htmlText: string, buttons?: InlineActionButton[][]): Promise<void>;
  sendApprovalPrompt(id: string, htmlText: string): Promise<{ messageId: string }>;
  sendAskPrompt(id: string, htmlText: string, options?: string[]): Promise<{ messageId: string }>;
  updatePromptResolved(messageId: string, resolvedHtmlText: string): Promise<void>;
  startListening(onAction: (action: IncomingAction) => Promise<void>): void;
  stopListening(): void;
}
