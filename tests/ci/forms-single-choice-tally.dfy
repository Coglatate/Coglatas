// Manual verifier pilot for the valid, unweighted A/B/C examples in PR #3266.
// Each sequence element represents one accepted response with one configured choice.
datatype Choice = A | B | C

method Tally(responses: seq<Choice>) returns (a: nat, b: nat, c: nat)
  ensures a == multiset(responses)[A]
  ensures b == multiset(responses)[B]
  ensures c == multiset(responses)[C]
  ensures a + b + c == |responses|
{
  a, b, c := 0, 0, 0;
  var index := 0;
  while index < |responses|
    invariant 0 <= index <= |responses|
    invariant a == multiset(responses[..index])[A]
    invariant b == multiset(responses[..index])[B]
    invariant c == multiset(responses[..index])[C]
    invariant a + b + c == index
    decreases |responses| - index
  {
    var choice := responses[index];
    assert responses[..index + 1] == responses[..index] + [choice];
    if choice == A {
      a := a + 1;
    } else if choice == B {
      b := b + 1;
    } else {
      c := c + 1;
    }
    index := index + 1;
  }
  assert responses[..index] == responses;
}

method CheckSharedExamples()
{
  var a, b, c := Tally([]);
  assert (a, b, c) == (0, 0, 0);
  a, b, c := Tally([A]);
  assert (a, b, c) == (1, 0, 0);
  a, b, c := Tally([B, B, B, B]);
  assert (a, b, c) == (0, 4, 0);
  a, b, c := Tally([A, A, C, A, B, C, C, A, B]);
  assert (a, b, c) == (4, 2, 3);
  a, b, c := Tally([A, C, A, B, B, B, C, A, A, C, A, B, B, A, C, C]);
  assert (a, b, c) == (6, 5, 5);
}
