import type {
  WorkspaceBase,
  WorkspaceDocument,
} from '@velin/contracts/knowledge-workspace'
export type ResourceTarget =
  | { kind: 'base'; base: WorkspaceBase }
  | { kind: 'entry'; entry: WorkspaceDocument }
  | { kind: 'current'; entry: WorkspaceDocument }
  | { kind: 'recent' }
  | { kind: 'new' }
  | { kind: 'utilities' }
