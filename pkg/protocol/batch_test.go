package protocol

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestParseBatchDialogueAndAuto(t *testing.T) {
	subs := ParseBatchString("dialogue B,C once; auto 20 speak; next")
	if len(subs) != 3 {
		t.Fatalf("expected 3 subcommands, got %d", len(subs))
	}
	if subs[0].Action != "dialogue" || subs[0].Target != "B,C once" {
		t.Errorf("bad dialogue sub: %+v", subs[0])
	}
	if subs[1].Action != "autopilot" || subs[1].Target != "20 speak" {
		t.Errorf("bad autopilot sub: %+v", subs[1])
	}
	if subs[2].Action != "next" {
		t.Errorf("bad next sub: %+v", subs[2])
	}
}

func TestParseBatchSkip(t *testing.T) {
	subs := ParseBatchString("skip; next")
	if len(subs) != 2 {
		t.Fatalf("expected 2 subcommands, got %d", len(subs))
	}
	if subs[0].Action != "skip" || !subs[0].StopOnError {
		t.Errorf("bad skip sub: %+v", subs[0])
	}
	if subs[1].Action != "next" || !subs[1].StopOnError {
		t.Errorf("bad next sub: %+v", subs[1])
	}
}

func TestParseBatchQuotesSemicolonsAndContractions(t *testing.T) {
	// Semicolon inside double quotes must not split the command
	subs := ParseBatchString(`type input-1 "Hello; world"; gaps "a, b", "c, d"; sequence 'First time. Yeah, that's right.'; next`)
	if len(subs) != 4 {
		t.Fatalf("expected 4 subcommands, got %d: %+v", len(subs), subs)
	}
	if subs[0].Action != "type" || subs[0].Target != "input-1" || subs[0].Text != "Hello; world" {
		t.Errorf("unexpected type sub: %+v", subs[0])
	}
	if subs[1].Action != "gaps" || subs[1].Target != `"a, b", "c, d"` {
		t.Errorf("expected preserved multiple quoted gap args, got: %+v", subs[1])
	}
	if subs[2].Action != "sequence" || subs[2].Target != "First time. Yeah, that's right." {
		t.Errorf("expected contraction preserved inside single quotes, got: %+v", subs[2])
	}
	if subs[3].Action != "next" {
		t.Errorf("unexpected next sub: %+v", subs[3])
	}

	// Internal nested quotes and possessives must not be stripped
	subs2 := ParseBatchString(`type input-1 "he said 'hi'"; gaps don't, students'; next`)
	if len(subs2) != 3 {
		t.Fatalf("expected 3 subcommands, got %d: %+v", len(subs2), subs2)
	}
	if subs2[0].Text != "he said 'hi'" {
		t.Errorf("inner trailing quote was corrupted: %q", subs2[0].Text)
	}
	if subs2[1].Target != "don't, students'" {
		t.Errorf("possessive apostrophe was corrupted: %q", subs2[1].Target)
	}
}

func TestParseBatchScrollWaitAndSolveEdgeCases(t *testing.T) {
	subs := ParseBatchString(`scroll UP 650; wait; solve dialog; solve bogus`)
	if len(subs) != 4 {
		t.Fatalf("expected 4 subcommands, got %d: %+v", len(subs), subs)
	}
	if subs[0].Action != "scroll" || subs[0].Direction != "up" || subs[0].Amount != 650 {
		t.Errorf("unexpected scroll sub: %+v", subs[0])
	}
	if subs[1].Action != "sleep" || subs[1].DelayMs != 200 {
		t.Errorf("unexpected default wait sub: %+v", subs[1])
	}
	if subs[2].Action != "skip_speaking" {
		t.Errorf("expected solve dialog -> skip_speaking, got: %+v", subs[2])
	}
	if subs[3].Action == "solve_choice" {
		t.Errorf("unknown solve strategy must not silently fall back to solve_choice: %+v", subs[3])
	}
}

func TestParseBatchStatusAndState(t *testing.T) {
	subs := ParseBatchString(`click act-2; status; state; solve gaps; solve sort; solve pair; solve order; solve auto`)
	if len(subs) != 8 {
		t.Fatalf("expected 8 subcommands, got %d: %+v", len(subs), subs)
	}
	if subs[1].Action != "status" || !subs[1].StopOnError {
		t.Errorf("expected status subcommand, got %+v", subs[1])
	}
	if subs[2].Action != "status" || !subs[2].StopOnError {
		t.Errorf("expected state -> status subcommand, got %+v", subs[2])
	}
	if subs[3].Action != "solve_gaps" || subs[4].Action != "solve_sort" || subs[5].Action != "solve_pair" || subs[6].Action != "solve_order" || subs[7].Action != "solve_auto" {
		t.Errorf("unexpected solve subcommands: %+v", subs[3:])
	}
}

func TestParseBatchWaitUnitsEvalAndResponseFields(t *testing.T) {
	subs := ParseBatchString(`wait 2s; wait 1500ms; eval "button.item"`)
	if len(subs) != 3 {
		t.Fatalf("expected 3 subcommands, got %d: %+v", len(subs), subs)
	}
	if subs[0].Action != "sleep" || subs[0].DelayMs != 2000 || subs[0].Target != "2000" {
		t.Errorf("expected wait 2s -> 2000ms, got %+v", subs[0])
	}
	if subs[1].Action != "sleep" || subs[1].DelayMs != 1500 || subs[1].Target != "1500" {
		t.Errorf("expected wait 1500ms -> 1500ms, got %+v", subs[1])
	}
	if subs[2].Action != "eval" || subs[2].Target != "button.item" {
		t.Errorf("expected eval button.item, got %+v", subs[2])
	}

	needAgent := true
	resp := Response{
		Success:    true,
		StoppedAt:  "lesson_completed",
		NeedsAgent: &needAgent,
		Steps:      []string{"solved order sentence"},
	}
	raw, err := json.Marshal(resp)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	s := string(raw)
	if !strings.Contains(s, `"stoppedAt":"lesson_completed"`) || !strings.Contains(s, `"steps":["solved order sentence"]`) {
		t.Errorf("expected Response to serialize stoppedAt and steps, got %s", s)
	}
}

func TestParseBatchPreservesUnknownActionsQuotedSpacesAndRejectsNaNWait(t *testing.T) {
	subs := ParseBatchString(`clik opt-1; wait nans; wait infs; type "input-1" " hello "; drag "item-1" "slot-1"; next`)
	if len(subs) != 6 {
		t.Fatalf("expected 6 subcommands (unknown commands must not be silently dropped), got %d: %+v", len(subs), subs)
	}
	if subs[0].Action != "clik" || subs[0].Target != "opt-1" || !subs[0].StopOnError {
		t.Errorf("expected unknown action clik with StopOnError=true, got %+v", subs[0])
	}
	if subs[1].Action != "wait" || subs[1].DelayMs != 0 {
		t.Errorf("expected wait nans not parsed as numeric sleep, got %+v", subs[1])
	}
	if subs[2].Action != "wait" || subs[2].DelayMs != 0 {
		t.Errorf("expected wait infs not parsed as numeric sleep, got %+v", subs[2])
	}
	if subs[3].Action != "type" || subs[3].Target != "input-1" || subs[3].Text != " hello " {
		t.Errorf("expected type target unwrapped and inner spaces preserved, got %+v", subs[3])
	}
	if subs[4].Action != "drag" || subs[4].Source != "item-1" || subs[4].Target != "slot-1" {
		t.Errorf("expected drag endpoints unwrapped, got %+v", subs[4])
	}
}

func TestNormalizeAutopilotHumanize(t *testing.T) {
	tests := []struct {
		name      string
		tokens    []string
		wantTgt   string
		wantLevel string
		wantErr   bool
	}{
		{name: "plain turbo", tokens: []string{"40", "speak"}, wantTgt: "40 speak", wantLevel: ""},
		{name: "bare flag defaults normal", tokens: []string{"--humanize"}, wantTgt: "humanize:normal", wantLevel: "normal"},
		{name: "bare flag before number", tokens: []string{"--humanize", "40", "speak"}, wantTgt: "40 speak humanize:normal", wantLevel: "normal"},
		{name: "equals fast", tokens: []string{"--humanize=fast"}, wantTgt: "humanize:fast", wantLevel: "fast"},
		{name: "equals slow with speak", tokens: []string{"40", "speak", "--humanize=SLOW"}, wantTgt: "40 speak humanize:slow", wantLevel: "slow"},
		{name: "separate arg slow", tokens: []string{"--humanize", "slow"}, wantTgt: "humanize:slow", wantLevel: "slow"},
		{name: "colon form", tokens: []string{"humanize:fast"}, wantTgt: "humanize:fast", wantLevel: "fast"},
		{name: "invalid explicit level", tokens: []string{"--humanize=turbo"}, wantErr: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			gotTgt, gotLvl, err := NormalizeAutopilotHumanize(tc.tokens)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error for %v, got (%q, %q, nil)", tc.tokens, gotTgt, gotLvl)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error for %v: %v", tc.tokens, err)
			}
			if gotTgt != tc.wantTgt || gotLvl != tc.wantLevel {
				t.Fatalf("NormalizeAutopilotHumanize(%v) = (%q, %q), want (%q, %q)", tc.tokens, gotTgt, gotLvl, tc.wantTgt, tc.wantLevel)
			}
		})
	}

	if !HasHumanizeToken("40 humanize:slow") || HasHumanizeToken("40 speak") {
		t.Fatal("HasHumanizeToken returned unexpected result")
	}
}
