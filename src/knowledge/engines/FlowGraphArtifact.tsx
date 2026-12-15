// Lazy-loaded React Flow (@xyflow/react) + Dagre (@dagrejs/dagre) interactive
// graph renderer for system architectures, decision trees, concept maps,
// dependency graphs, and network topologies. Supports zoom, pan, dragging,
// node inspection, inline label editing, and JSON/SVG export.

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  Position,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import dagre from '@dagrejs/dagre';
import { Download, Plus } from 'lucide-react';
import { ARTIFACT_LIMITS, type FlowArtifact } from '../artifacts/schema';
import { artifactToJson, saveExportText } from '../artifacts/export';
import { useKnowledgeTheme } from '../theme';

const handles = {
  TB: [Position.Bottom, Position.Top],
  BT: [Position.Top, Position.Bottom],
  LR: [Position.Right, Position.Left],
  RL: [Position.Left, Position.Right],
};

function unusedId(prefix: string, items: { id?: string }[]) {
  let index = items.length + 1;
  while (items.some(item => item.id === `${prefix}${index}`)) index++;
  return `${prefix}${index}`;
}

const MIN_NODE_W = 168;
const MAX_NODE_W = 264;

function nodeDimensions(label: string, detail?: string) {
  const width = Math.min(MAX_NODE_W, Math.max(MIN_NODE_W, Math.round(label.length * 7.6 + 44)));
  const height = detail ? 72 : 52;
  return { width, height };
}

function layoutGraph(
  artifact: FlowArtifact,
  accentColor: string,
  prevPositions?: Map<string, { x: number; y: number }>,
): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: artifact.direction, nodesep: 42, ranksep: 68, marginx: 24, marginy: 24 });

  for (const node of artifact.nodes) {
    const dims = nodeDimensions(node.label, node.detail);
    g.setNode(node.id, dims);
  }
  for (const edge of artifact.edges) {
    g.setEdge(edge.from, edge.to);
  }

  dagre.layout(g);

  const nodes: Node[] = artifact.nodes.map((node) => {
    const dims = nodeDimensions(node.label, node.detail);
    const pos = g.node(node.id) ?? { x: 0, y: 0 };
    const existing = prevPositions?.get(node.id);
    return {
      id: node.id,
      sourcePosition: handles[artifact.direction][0],
      targetPosition: handles[artifact.direction][1],
      position: existing ?? { x: pos.x - dims.width / 2, y: pos.y - dims.height / 2 },
      style: { width: dims.width, minHeight: dims.height },
      data: {
        label: node.detail ? (
          <div className="kw-flow-node-content">
            <span className="kw-flow-node-title">{node.label}</span>
            <span className="kw-flow-node-detail">{node.detail}</span>
          </div>
        ) : (
          <div className="kw-flow-node-content">
            <span className="kw-flow-node-title">{node.label}</span>
          </div>
        ),
        rawLabel: node.label,
        detail: node.detail,
        kind: node.kind,
      },
      className: `kw-flow-node kw-flow-kind-${node.kind}`,
    };
  });

  const edges: Edge[] = artifact.edges.map((edge, idx) => ({
    id: edge.id ?? `e-${idx}`,
    source: edge.from,
    target: edge.to,
    label: edge.label,
    animated: Boolean(edge.animated),
    style: edge.dashed ? { strokeDasharray: '5 4', stroke: accentColor } : { stroke: accentColor },
    markerEnd: { type: MarkerType.ArrowClosed, color: accentColor },
  }));

  return { nodes, edges };
}

export interface FlowGraphArtifactProps {
  artifact: FlowArtifact;
  expanded?: boolean;
  onUpdateArtifact?: (next: FlowArtifact) => void;
}

export function FlowGraphArtifact({
  artifact,
  expanded = false,
  onUpdateArtifact,
}: FlowGraphArtifactProps) {
  const palette = useKnowledgeTheme();
  const initial = useMemo(() => layoutGraph(artifact, palette.accent), [artifact.id, artifact.direction]);
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showMinimap, setShowMinimap] = useState(expanded);
  const [status, setStatus] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  const [detailDraft, setDetailDraft] = useState('');

  const topologyKey = `${artifact.id}:${artifact.direction}:${artifact.nodes.map((n) => n.id).join(',')}`;

  useEffect(() => {
    setNodes((cur) => {
      const sameStructure =
        cur.length === artifact.nodes.length &&
        cur.every((n, i) => n.id === artifact.nodes[i]?.id);
      const prevPositions = sameStructure
        ? new Map(cur.map((n) => [n.id, n.position]))
        : undefined;
      return layoutGraph(artifact, palette.accent, prevPositions).nodes;
    });
    setEdges(layoutGraph(artifact, palette.accent).edges);
  }, [topologyKey, artifact, palette.accent, setNodes, setEdges]);

  const selectedNode = useMemo(
    () => artifact.nodes.find((n) => n.id === selectedId) ?? null,
    [artifact.nodes, selectedId],
  );

  useEffect(() => {
    setLabelDraft(selectedNode?.label ?? '');
    setDetailDraft(selectedNode?.detail ?? '');
  }, [selectedNode?.id, selectedNode?.label, selectedNode?.detail]);

  const applyNodeEdits = useCallback(
    (nextLabel: string, nextDetail: string, commitLabelIfEmpty = false) => {
      if (!selectedId) return;
      const effectiveLabel =
        nextLabel.trim().length > 0
          ? nextLabel
          : commitLabelIfEmpty
            ? selectedNode?.label || 'Node'
            : null;
      if (!effectiveLabel) return;
      const cleanDetail = nextDetail.trim() ? nextDetail : undefined;
      const nextNodes = artifact.nodes.map((n) =>
        n.id === selectedId ? { ...n, label: effectiveLabel, detail: cleanDetail } : n,
      );
      onUpdateArtifact?.({ ...artifact, nodes: nextNodes });
    },
    [artifact, onUpdateArtifact, selectedId, selectedNode?.label],
  );

  const handleAddNode = useCallback(() => {
    const nextId = unusedId('n', artifact.nodes);
    const nextArtifact: FlowArtifact = {
      ...artifact,
      nodes: [...artifact.nodes, { id: nextId, label: `Node ${artifact.nodes.length + 1}`, kind: 'process' }],
      edges:
        selectedId && artifact.edges.length < ARTIFACT_LIMITS.maxEdges && artifact.nodes.some((n) => n.id === selectedId)
          ? [...artifact.edges, { id: unusedId('e', artifact.edges), from: selectedId, to: nextId }]
          : artifact.edges,
    };
    onUpdateArtifact?.(nextArtifact);
    setSelectedId(nextId);
  }, [artifact, onUpdateArtifact, selectedId]);

  const handleExportJson = useCallback(async () => {
    try {
      const saved = await saveExportText(`${artifact.id}.json`, artifactToJson(artifact), 'application/json', 'json');
      if (saved) setStatus('Graph JSON exported.');
    } catch {
      setStatus('Export failed.');
    }
  }, [artifact]);

  return (
    <div className="kw-flow-wrap">
      <div className="kw-subtoolbar" role="toolbar" aria-label="Graph controls">
        <div className="kw-subtoolbar-group">
          <span className="kw-badge">
            {artifact.nodes.length} nodes · {artifact.edges.length} edges
          </span>
          <button
            type="button"
            className="kw-mini-btn"
            aria-pressed={showMinimap}
            onClick={() => setShowMinimap((v) => !v)}
          >
            Minimap
          </button>
          {onUpdateArtifact && (
            <button type="button" className="kw-mini-btn" onClick={handleAddNode} disabled={artifact.nodes.length >= ARTIFACT_LIMITS.maxNodes} title="Add node">
              <Plus size={12} />
              <span>Add node</span>
            </button>
          )}
        </div>
        <div className="kw-subtoolbar-group">
          <button type="button" className="kw-mini-btn" onClick={() => void handleExportJson()}>
            <Download size={12} />
            <span>JSON</span>
          </button>
        </div>
      </div>

      <div
        className={`kw-flow-canvas ${expanded ? 'is-expanded' : ''}`}
        aria-label={`Interactive graph: ${artifact.title}`}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          nodesConnectable={!!onUpdateArtifact && artifact.edges.length < ARTIFACT_LIMITS.maxEdges}
          onConnect={({ source, target }) => {
            if (!onUpdateArtifact || artifact.edges.length >= ARTIFACT_LIMITS.maxEdges) return;
            onUpdateArtifact({
              ...artifact,
              edges: [...artifact.edges, { id: unusedId('e', artifact.edges), from: source, to: target }],
            });
          }}
          deleteKeyCode={null}
          onNodeClick={(_, node) => setSelectedId(node.id)}
          onPaneClick={() => setSelectedId(null)}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          className={palette.dark ? 'dark' : 'light'}
          proOptions={{ hideAttribution: true }}
        >
          <Background color={palette.border} gap={18} />
          <Controls showInteractive={false} />
          {showMinimap && (
            <MiniMap
              pannable
              zoomable
              nodeColor={palette.accentSoft}
              nodeStrokeColor={palette.accent}
              maskColor={palette.dark ? 'rgba(20, 26, 22, 0.72)' : 'rgba(250, 250, 245, 0.72)'}
            />
          )}
        </ReactFlow>
      </div>

      {selectedNode && (
        <div className="kw-flow-inspector" aria-label="Selected node details">
          <div className="kw-flow-inspector-head">
            <strong>{selectedNode.label}</strong>
            <span className="kw-badge">{selectedNode.kind}</span>
          </div>
          {onUpdateArtifact ? (
            <div className="kw-flow-inspector-fields">
              <label>
                Label
                <input
                  type="text"
                  value={labelDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setLabelDraft(val);
                    applyNodeEdits(val, detailDraft, false);
                  }}
                  onBlur={() => {
                    if (!labelDraft.trim()) {
                      setLabelDraft(selectedNode.label);
                    }
                  }}
                />
              </label>
              <label>
                Detail
                <input
                  type="text"
                  value={detailDraft}
                  placeholder="Add description or notes…"
                  onChange={(e) => {
                    const val = e.target.value;
                    setDetailDraft(val);
                    applyNodeEdits(labelDraft, val, true);
                  }}
                />
              </label>
            </div>
          ) : (
            selectedNode.detail && <p>{selectedNode.detail}</p>
          )}
        </div>
      )}

      {status && (
        <p className="kw-status-note" role="status">
          {status}
        </p>
      )}
    </div>
  );
}

export default FlowGraphArtifact;
