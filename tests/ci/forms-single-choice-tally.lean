-- Manual proof for valid, unweighted A/B/C responses from PR #3266.
namespace FormsTally

inductive Choice where
  | a | b | c

structure Counts where
  a : Nat
  b : Nat
  c : Nat
  deriving DecidableEq

def Counts.total (counts : Counts) : Nat :=
  counts.a + counts.b + counts.c

def Counts.addChoice (counts : Counts) (choice : Choice) : Counts :=
  match choice with
  | .a => { counts with a := counts.a + 1 }
  | .b => { counts with b := counts.b + 1 }
  | .c => { counts with c := counts.c + 1 }

def tally : List Choice → Counts
  | [] => ⟨0, 0, 0⟩
  | choice :: rest => (tally rest).addChoice choice

theorem tally_total (responses : List Choice) : (tally responses).total = responses.length := by
  induction responses with
  | nil => rfl
  | cons choice rest hypothesis =>
    cases choice <;>
      simpa [tally, Counts.addChoice, Counts.total, Nat.add_assoc, Nat.add_comm, Nat.add_left_comm]
        using congrArg (fun total : Nat => total + 1) hypothesis

example : tally [] = ⟨0, 0, 0⟩ := by decide
example : tally [.a] = ⟨1, 0, 0⟩ := by decide
example : tally [.b, .b, .b, .b] = ⟨0, 4, 0⟩ := by decide
example : tally [.a, .a, .c, .a, .b, .c, .c, .a, .b] = ⟨4, 2, 3⟩ := by decide
example : tally [.a, .c, .a, .b, .b, .b, .c, .a, .a, .c, .a, .b, .b, .a, .c, .c] =
    ⟨6, 5, 5⟩ := by decide

#print axioms tally_total

end FormsTally
