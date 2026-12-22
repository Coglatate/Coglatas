-- A valid normalized response has at most one selection of each option.
namespace FormsMultipleChoiceTally

structure Selection where
  a : Bool
  b : Bool
  c : Bool

def indicator (value : Bool) : Nat := if value then 1 else 0

def Selection.size (selection : Selection) : Nat :=
  indicator selection.a + indicator selection.b + indicator selection.c

def Selection.hasAnswer (selection : Selection) : Bool :=
  selection.a || selection.b || selection.c

structure Counts where
  a : Nat
  b : Nat
  c : Nat
  answered : Nat
  deriving DecidableEq

def Counts.totalSelections (counts : Counts) : Nat := counts.a + counts.b + counts.c

def tally : List Selection → Counts
  | [] => ⟨0, 0, 0, 0⟩
  | selection :: rest =>
    let previous := tally rest
    ⟨previous.a + indicator selection.a,
     previous.b + indicator selection.b,
     previous.c + indicator selection.c,
     previous.answered + indicator selection.hasAnswer⟩

theorem totalSelections (responses : List Selection) :
    (tally responses).totalSelections = (responses.map Selection.size).sum := by
  induction responses with
  | nil => rfl
  | cons selection rest hypothesis =>
    simpa [tally, Counts.totalSelections, Selection.size, Nat.add_assoc, Nat.add_comm, Nat.add_left_comm]
      using congrArg (fun total : Nat => total + selection.size) hypothesis

theorem answeredResponses (responses : List Selection) :
    (tally responses).answered = (responses.filter Selection.hasAnswer).length := by
  induction responses with
  | nil => rfl
  | cons selection rest hypothesis =>
    cases answer : selection.hasAnswer <;>
      simp [tally, indicator, answer, hypothesis]

inductive Choice where
  | a | b | c

def Selection.includes (selection : Selection) : Choice → Bool
  | .a => selection.a
  | .b => selection.b
  | .c => selection.c

def Counts.forChoice (counts : Counts) : Choice → Nat
  | .a => counts.a
  | .b => counts.b
  | .c => counts.c

theorem optionCount (responses : List Selection) (choice : Choice) :
    (tally responses).forChoice choice =
      (responses.filter (fun selection => selection.includes choice)).length := by
  induction responses with
  | nil => cases choice <;> rfl
  | cons selection rest hypothesis =>
    have step : (tally (selection :: rest)).forChoice choice =
        (tally rest).forChoice choice + indicator (selection.includes choice) := by
      cases choice <;> rfl
    rw [step, hypothesis]
    cases selected : selection.includes choice <;>
      simp [List.filter, selected, indicator]

example : tally [] = ⟨0, 0, 0, 0⟩ := by decide
-- The Alloy denominator witness accepts an omitted response and a response selecting A and B.
example : tally [⟨false, false, false⟩, ⟨true, true, false⟩] = ⟨1, 1, 0, 1⟩ := by decide
example : tally [⟨true, true, false⟩, ⟨false, true, false⟩,
    ⟨false, false, false⟩, ⟨true, true, true⟩] = ⟨2, 3, 1, 3⟩ := by decide

#print axioms totalSelections
#print axioms answeredResponses
#print axioms optionCount

end FormsMultipleChoiceTally
