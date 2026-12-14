
import ELK from 'elkjs/lib/elk.bundled.js';
import type { Node, Edge } from '@xyflow/react';

const elk = new ELK();

const DEFAULT_SIZE: Record<string, { width: number; height: number }> = {
    technologicalStep: { width: 200, height: 80 },
    logicalTransition: { width: 200, height: 40 },
    nestedOperation: { width: 200, height: 100 },
    branchBus: { width: 240, height: 40 },
};

export async function applyElkLayout(
    nodes: Node[],
    edges: Edge[]
): Promise<Node[]> {
    const layoutNodes = nodes.filter(node => node.type !== 'comment');

    if (layoutNodes.length === 0) return nodes;

    const nodeIds = new Set(layoutNodes.map(node => node.id));

    const children = layoutNodes.map(node => {
        const fallback = DEFAULT_SIZE[node.type ?? ''] ?? {
            width: 200,
            height: 80,
        };

        return {
            id: node.id,
            width: node.measured?.width ?? node.width ?? fallback.width,
            height: node.measured?.height ?? node.height ?? fallback.height,
        };
    });

    const elkEdges = edges
        .filter(edge =>
            nodeIds.has(edge.source) &&
            nodeIds.has(edge.target) &&
            !edge.id.startsWith('comment_edge_')
        )
        .map(edge => ({
            id: edge.id,
            sources: [edge.source],
            targets: [edge.target],
        }));

    const graph = {
        id: 'root',
        layoutOptions: {
            'elk.algorithm': 'layered',
            'elk.direction': 'DOWN',
            'elk.edgeRouting': 'ORTHOGONAL',
            'elk.layered.spacing.nodeNodeBetweenLayers': '100',
            'elk.spacing.nodeNode': '70',
            'elk.spacing.edgeNode': '30',
            'elk.spacing.edgeEdge': '25',
            'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
            'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
            'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
            'elk.padding': '[top=40,left=40,bottom=40,right=40]',
        },
        children,
        edges: elkEdges,
    };

    const result = await elk.layout(graph);

    const positions = new Map(
        (result.children ?? []).map(node => [
            node.id,
            { x: node.x ?? 0, y: node.y ?? 0 },
        ])
    );

    return nodes.map(node => {
        if (node.type === 'comment') return node;

        const position = positions.get(node.id);

        if (!position) return node;

        return {
            ...node,
            position,
        };
    });
}
