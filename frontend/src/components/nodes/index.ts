import { StepNode } from './StepNode';
import { TransitionNode } from './TransitionNode';
import { OperationNode } from './OperationNode';
import { CommentNode } from './CommentNode';
import { BranchBusNode } from './BranchBusNode';

export const nodeTypes = {
    technologicalStep: StepNode,
    logicalTransition: TransitionNode,
    nestedOperation: OperationNode,
    comment: CommentNode,
    branchBus: BranchBusNode,
};