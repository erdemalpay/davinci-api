export const GAME_ASSIGNMENT_LEARNED = 'gameAssignment.learned';

export interface GameAssignmentLearnedEvent {
  assignmentId: number;
  title: string;
  assignedTo: string;
  assignedToName: string;
  verifier: string;
}
