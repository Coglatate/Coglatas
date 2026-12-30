// Valid normalized responses contain a set of the configured choices.
datatype Choice = A | B | C

function Indicator(value: bool): nat {
  if value then 1 else 0
}

function CountPrefix(responses: seq<set<Choice>>, length: nat, matches: set<Choice> -> bool): nat
  requires length <= |responses|
  decreases length
{
  if length == 0 then 0
  else CountPrefix(responses, length - 1, matches) + Indicator(matches(responses[length - 1]))
}

function SelectionsInPrefix(responses: seq<set<Choice>>, length: nat): nat
  requires length <= |responses|
  decreases length
{
  if length == 0 then 0
  else SelectionsInPrefix(responses, length - 1) + |responses[length - 1]|
}

lemma SelectionCardinality(selection: set<Choice>)
  ensures |selection| == Indicator(A in selection) + Indicator(B in selection) + Indicator(C in selection)
{
  forall choice | choice in selection
    ensures choice in {A, B, C}
  {
    match choice
    case A =>
    case B =>
    case C =>
  }
  assert selection <= {A, B, C};
  assert selection ==
    (if A in selection then {A} else {}) +
    (if B in selection then {B} else {}) +
    (if C in selection then {C} else {});
}

method Tally(responses: seq<set<Choice>>) returns (a: nat, b: nat, c: nat, answered: nat)
  ensures a == CountPrefix(responses, |responses|, selection => A in selection)
  ensures b == CountPrefix(responses, |responses|, selection => B in selection)
  ensures c == CountPrefix(responses, |responses|, selection => C in selection)
  ensures answered == CountPrefix(responses, |responses|, selection => selection != {})
  ensures a + b + c == SelectionsInPrefix(responses, |responses|)
{
  a, b, c, answered := 0, 0, 0, 0;
  var index := 0;
  while index < |responses|
    invariant 0 <= index <= |responses|
    invariant a == CountPrefix(responses, index, selection => A in selection)
    invariant b == CountPrefix(responses, index, selection => B in selection)
    invariant c == CountPrefix(responses, index, selection => C in selection)
    invariant answered == CountPrefix(responses, index, selection => selection != {})
    invariant a + b + c == SelectionsInPrefix(responses, index)
    decreases |responses| - index
  {
    var selection := responses[index];
    SelectionCardinality(selection);
    if A in selection { a := a + 1; }
    if B in selection { b := b + 1; }
    if C in selection { c := c + 1; }
    if selection != {} { answered := answered + 1; }
    index := index + 1;
  }
}

method CheckSharedExamples()
{
  var a, b, c, answered := Tally([]);
  assert (a, b, c, answered) == (0, 0, 0, 0);
  a, b, c, answered := Tally([{}, {A, B}]);
  assert (a, b, c, answered) == (1, 1, 0, 1);
  a, b, c, answered := Tally([{A, B}, {B}, {}, {A, B, C}]);
  assert (a, b, c, answered) == (2, 3, 1, 3);
}
