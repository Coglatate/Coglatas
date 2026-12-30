#r "../bin/Debug/net11.0/FsCheck.dll"

// Run after building the Debug test assembly with locked dependencies.
open System
open System.IO
open System.Reflection
open System.Runtime.Loader
open System.Collections.Generic
open System.Threading.Tasks
open FsCheck

let bin = Path.GetFullPath(Path.Combine(__SOURCE_DIRECTORY__, "../bin/Debug/net11.0"))
AssemblyLoadContext.Default.add_Resolving(fun ctx name ->
    let path = Path.Combine(bin, name.Name + ".dll")
    if File.Exists(path) then ctx.LoadFromAssemblyPath(path) else null)
let assembly = AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(bin, "Coglatas.Tests.dll"))
let fixture = assembly.GetType("Coglatas.Tests.Forms.FormServiceTests", true)
let flags = BindingFlags.NonPublic ||| BindingFlags.Static
let check = fixture.GetMethod("CheckMultipleChoiceSummary", flags)
let assertSummary = fixture.GetMethod("AssertMultipleChoiceSummary", flags)
let labels = "ABCD"
let baseline = { Rnd = Rnd(3254UL, 3239UL); Size = None }
let control, replay, maxTests, endSize =
    match fsi.CommandLineArgs |> Array.skip 1 with
    | [||] -> false, baseline, 60, 16
    | [| "extended" |] -> false, baseline, 512, 32
    | [| "control" |] -> true, baseline, 60, 16
    | [| "control"; "direct" |] ->
        true, { Rnd = Rnd(13864179679508711442UL, 2482987366352331649UL); Size = Some 2 }, 60, 16
    | _ -> invalidArg "arguments" "Use no arguments, extended, control, or control direct."
let config =
    Config.QuickThrowOnFailure.WithMaxTest(maxTests).WithEndSize(endSize).WithReplay(Some replay)

Check.One(config, fun (masks: int array) ->
    let selections =
        masks |> Array.map (fun mask ->
            labels |> Seq.indexed |> Seq.choose (fun (i, c) ->
                if mask &&& (1 <<< i) <> 0 then Some c else None) |> Seq.toArray |> String)
    let invocation =
        if control then
            let options = labels |> Seq.map string |> Seq.toArray
            let expected = options |> Array.map (fun label ->
                let count = selections |> Array.filter (fun selection -> selection.Contains(label, StringComparison.Ordinal)) |> Array.length
                KeyValuePair(label, count + (if label = "A" && count > 0 then 1 else 0)))
            assertSummary.Invoke(null, [| box selections; box options; box expected |])
        else check.Invoke(null, [| box selections |])
    (invocation :?> Task).GetAwaiter().GetResult()
    true)
