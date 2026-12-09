export type Shot = { phone: string; desktop: string; phone2: string; desktop2: string; at: number; busy: boolean; err: string; isDraft: boolean }
export type CodeView = { text: string; at: number }
export type EditState = { on: boolean; base: string; msg: string; seq: number }

declare module 'claude-code' {
  interface PluginState {
    'site-studio': { shot: Shaped<Shot>; code: Shaped<CodeView>; edit: Shaped<EditState> }
  }
}
