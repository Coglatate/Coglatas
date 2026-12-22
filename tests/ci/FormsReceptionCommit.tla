------------------------ MODULE FormsReceptionCommit ------------------------
EXTENDS Naturals, Sequences

CONSTANTS AdmitAfterClose, MaxEvents

\* One operator, one respondent, one form, two publication revisions and one
\* idempotency key. History is bounded independently of TLC search depth.
VARIABLES revision, receptionOpen, pending, receiptRevision, history

vars == <<revision, receptionOpen, pending, receiptRevision, history>>

Record(kind, version) == [kind |-> kind, version |-> version]

Init ==
    /\ revision = 0
    /\ receptionOpen = FALSE
    /\ pending = FALSE
    /\ receiptRevision = 0
    /\ history = <<>>

Publish ==
    /\ revision < 2
    /\ ~receptionOpen
    /\ ~pending
    /\ revision' = revision + 1
    /\ history' = Append(history, Record("publish", revision'))
    /\ UNCHANGED <<receptionOpen, pending, receiptRevision>>

OpenReception ==
    /\ revision > 0
    /\ ~receptionOpen
    /\ receptionOpen' = TRUE
    /\ history' = Append(history, Record("open", revision))
    /\ UNCHANGED <<revision, pending, receiptRevision>>

CloseReception ==
    /\ receptionOpen
    /\ receptionOpen' = FALSE
    /\ history' = Append(history, Record("close", revision))
    /\ UNCHANGED <<revision, pending, receiptRevision>>

Begin ==
    /\ revision > 0
    /\ ~pending
    /\ IF receiptRevision = 0 THEN receptionOpen ELSE revision = receiptRevision
    /\ pending' = TRUE
    /\ history' = Append(history, Record("begin", revision))
    /\ UNCHANGED <<revision, receptionOpen, receiptRevision>>

Resolve ==
    /\ pending
    /\ pending' = FALSE
    /\ IF receiptRevision # 0
       THEN /\ history' = Append(history, Record("replay", receiptRevision))
            /\ UNCHANGED receiptRevision
       ELSE IF receptionOpen \/ AdmitAfterClose
            THEN /\ receiptRevision' = revision
                 /\ history' = Append(history, Record("accept", revision))
            ELSE /\ history' = Append(history, Record("deny", revision))
                 /\ UNCHANGED receiptRevision
    /\ UNCHANGED <<revision, receptionOpen>>

Next ==
    /\ Len(history) < MaxEvents
    /\ (Publish \/ OpenReception \/ CloseReception \/ Begin \/ Resolve)

Spec == Init /\ [][Next]_vars

RECURSIVE OpenInHistory(_)
OpenInHistory(events) ==
    IF Len(events) = 0 THEN FALSE
    ELSE CASE events[Len(events)].kind = "open" -> TRUE
           [] events[Len(events)].kind = "close" -> FALSE
           [] OTHER -> OpenInHistory(SubSeq(events, 1, Len(events) - 1))

Accepted(events) == SelectSeq(events, LAMBDA event: event.kind = "accept")

\* Reference the sequence of public outcomes, not the receipt or open flags.
CommitRequiresOpen ==
    \A position \in 1..Len(history):
        history[position].kind = "accept" =>
            OpenInHistory(SubSeq(history, 1, position - 1))

ReceiptMatchesHistory ==
    LET accepted == Accepted(history) IN
    /\ Len(accepted) <= 1
    /\ receiptRevision = (IF Len(accepted) = 0 THEN 0 ELSE accepted[1].version)
    /\ \A position \in 1..Len(history):
        history[position].kind = "replay" =>
            Accepted(SubSeq(history, 1, position - 1)) = <<Record("accept", history[position].version)>>

\* TLC should refute this assertion on the correct transition system.
NoClosedReplayWitness ==
    ~\E position \in 1..Len(history):
        /\ history[position].kind = "replay"
        /\ ~OpenInHistory(SubSeq(history, 1, position - 1))

=============================================================================
