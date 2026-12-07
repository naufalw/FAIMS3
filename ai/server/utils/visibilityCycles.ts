// SPDX-License-Identifier: Apache-2.0

import type {NotebookDefinition} from '../dataModel.ts';
import {SurveyEditError} from '../surveyDraft.ts';
import {conditionReferences} from './conditionReferences.ts';

type UiSpec = NotebookDefinition['uiSpec'];
type VisibilityNode = {kind: 'field' | 'section'; id: string};
type Path = (string | number)[];
type Edge = {target: string; path?: Path};

const key = ({kind, id}: VisibilityNode) => `${kind}:${id}`;

function findVisibilityCycles(
  {viewsets, fields, views}: UiSpec,
  formId: string,
  editedNode?: VisibilityNode
) {
  const nodes = new Map<string, VisibilityNode>();
  const edges = new Map<string, Edge[]>();
  function addNode(node: VisibilityNode) {
    const id = key(node);
    if (!nodes.has(id)) {
      nodes.set(id, node);
      edges.set(id, []);
    }
    return id;
  }

  for (const sectionId of new Set(viewsets[formId].views)) {
    if (!Object.hasOwn(views, sectionId)) continue;
    const section = addNode({kind: 'section', id: sectionId});
    for (const fieldId of new Set(views[sectionId].fields)) {
      if (!Object.hasOwn(fields, fieldId)) continue;
      const field = addNode({kind: 'field', id: fieldId});
      // A field can only be visible when its containing section is visible.
      edges.get(field)!.push({target: section});
    }
  }

  for (const [id, node] of nodes) {
    const collection = node.kind === 'field' ? 'fields' : 'views';
    const condition = (node.kind === 'field' ? fields : views)[node.id]
      .condition;
    for (const {fieldId, childIndices} of conditionReferences(condition)) {
      const target = key({kind: 'field', id: fieldId});
      if (!nodes.has(target)) continue;
      edges.get(id)!.push({
        target,
        path: [
          'uiSpec',
          collection,
          node.id,
          'condition',
          ...childIndices.flatMap(index => ['conditions', index]),
        ],
      });
    }
  }

  const editedKey = editedNode && key(editedNode);
  const active = new Map<string, number>();
  const visited = new Set<string>();
  const issues = [];
  const stack: {id: string; edges: IterableIterator<Edge>; incoming?: Edge}[] =
    [];
  function visit(id: string, incoming?: Edge) {
    active.set(id, stack.length);
    const dependencies = edges.get(id)!;
    // An edit can repair a rule even if another rule still creates a cycle.
    const outgoing =
      id === editedKey
        ? dependencies.filter(edge => edge.path !== undefined)
        : dependencies;
    stack.push({id, edges: outgoing.values(), incoming});
    visited.add(id);
  }

  for (const root of editedKey ? [editedKey] : nodes.keys()) {
    if (!nodes.has(root) || visited.has(root)) continue;
    visit(root);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const {value: edge, done} = frame.edges.next();
      if (done) {
        active.delete(frame.id);
        stack.pop();
        continue;
      }
      const cycleStart = active.get(edge.target);
      if (
        cycleStart !== undefined &&
        (!editedKey || edge.target === editedKey)
      ) {
        const frames = stack.slice(cycleStart);
        const cycle = [
          ...frames.map(({id}) => nodes.get(id)!),
          nodes.get(edge.target)!,
        ];
        const conditionPaths = [
          ...frames.slice(1).map(({incoming}) => incoming?.path),
          edge.path,
        ].filter((path): path is Path => path !== undefined);
        issues.push({
          severity: 'error' as const,
          code: 'circular_visibility_dependency',
          formId,
          path: conditionPaths[0],
          conditionPaths,
          cycle,
          message: `Circular visibility dependency in form "${formId}": ${cycle.map(({kind, id}) => `${kind} "${id}"`).join(' → ')}.`,
        });
        if (editedKey) return issues;
      }
      if (!visited.has(edge.target)) visit(edge.target, edge);
    }
  }
  return issues;
}

type VisibilityCycleIssue = ReturnType<typeof findVisibilityCycles>[number];

export function surveyVisibilityCycleIssues(uiSpec: UiSpec) {
  return Object.keys(uiSpec.viewsets).flatMap(formId =>
    findVisibilityCycles(uiSpec, formId)
  );
}

export class VisibilityCycleError extends SurveyEditError {
  readonly issue: VisibilityCycleIssue;

  constructor(issue: VisibilityCycleIssue) {
    super('invalid_edit', issue.message);
    this.issue = issue;
  }
}

export function rejectVisibilityCycle(
  uiSpec: UiSpec,
  editedNode: VisibilityNode
) {
  for (const formId of Object.keys(uiSpec.viewsets)) {
    const [issue] = findVisibilityCycles(uiSpec, formId, editedNode);
    if (issue) throw new VisibilityCycleError(issue);
  }
}
