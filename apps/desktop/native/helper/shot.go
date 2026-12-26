// Pictures. A window is taken by itself, whatever lies over it, so no other app comes with it. Bungee's
// own windows are never taken, and masked places are painted over before anything is shrunk or sent.

package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
)

func (h *Helper) screenshot(p Params) (any, error) {
	if h.desk.Locked() {
		return nil, fail("unsupported", "The screen is locked, or a system prompt is in front.")
	}
	if l := h.desk.Limits(); l.NoPictures {
		return nil, fail("unsupported", l.Why)
	}
	s := h.space()
	edge := max(64, p.num("maxEdge", 1280))
	var pic *image.RGBA
	var at Rect
	if id := p.str("window"); id != "" {
		// A window that can't be taken on its own gets no picture. Never the whole screen instead: other
		// apps' windows, excluded ones included, would come with it.
		none := fail("unsupported", "That window cannot be captured on its own, so no picture was taken.")
		w, ok := h.findWindow(id)
		if !ok || w.Minimized {
			return nil, none
		}
		if h.own.has(w.PID) {
			return nil, fail("unsupported", "Bungee does not capture its own windows.")
		}
		if isSystemPrompt(w.names()...) {
			return nil, fail("unsupported", "Bungee does not capture system prompts.")
		}
		var err error
		if pic, at, err = h.desk.Picture(w.ID); err != nil || pic == nil {
			return nil, none
		}
	} else {
		want, ok := rectFrom(p.obj("region"))
		screen := s.nearest(Pt{}, inPoints)
		if ok {
			screen = s.nearest(want.Middle(), inPoints)
			at = s.Pixels(want).Cut(screen.Pixels)
		} else {
			at = screen.Pixels
		}
		if at.Empty() {
			return nil, fail("unsupported", "That place is not on a screen.")
		}
		pic = h.gather(at)
	}
	painted := []Obj{}
	for _, m := range p.list("masks") {
		o, _ := m.(Obj)
		r, ok := rectFrom(Params(o))
		if !ok {
			continue
		}
		in := s.Pixels(r).Cut(at)
		if in.Empty() {
			continue
		}
		// Two pixels more on every side, so soft edges are covered too.
		black(pic, Rect{in.X - at.X - 2, in.Y - at.Y - 2, in.W + 4, in.H + 4})
		painted = append(painted, rectJSON(s.Points(in)))
	}
	small := shrink(pic, edge)
	var out bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := enc.Encode(&out, small); err != nil {
		return nil, fail("internal", "Could not encode the screenshot.")
	}
	scale := s.of(at).Scale
	return Obj{
		"png": base64.StdEncoding.EncodeToString(out.Bytes()), "width": small.Rect.Dx(), "height": small.Rect.Dy(),
		"region": rectJSON(s.Points(at)), "pixelsPerPoint": scale * float64(small.Rect.Dx()) / at.W, "masked": painted,
	}, nil
}

// gather puts a part of the screen together from the windows in it, the lowest first. Bungee's own are
// left out, and so are system prompts: what lies under them shows instead.
func (h *Helper) gather(at Rect) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, int(at.W), int(at.H)))
	black(out, Rect{W: at.W, H: at.H})
	var in []Window
	for _, w := range h.desk.Windows() {
		if w.Minimized || h.own.has(w.PID) || isSystemPrompt(w.names()...) || !w.Rect.Meets(at) {
			continue
		}
		in = append(in, w)
		if !w.Popup && w.Rect.Covers(at) {
			break
		}
	}
	for i := len(in) - 1; i >= 0; i-- {
		pic, r, err := h.desk.Picture(in[i].ID)
		if err != nil || pic == nil {
			// What can't be taken is covered, so that what lies under it is not shown as if it were on top.
			c := in[i].Rect.Cut(at)
			black(out, Rect{c.X - at.X, c.Y - at.Y, c.W, c.H})
			continue
		}
		c := r.Cut(at)
		if c.Empty() {
			continue
		}
		to := image.Rect(int(c.X-at.X), int(c.Y-at.Y), int(c.Right()-at.X), int(c.Bottom()-at.Y))
		draw.Draw(out, to, pic, image.Pt(int(c.X-r.X), int(c.Y-r.Y)), draw.Src)
	}
	return out
}

func black(p *image.RGBA, r Rect) {
	to := image.Rect(int(math.Floor(r.X)), int(math.Floor(r.Y)), int(math.Ceil(r.Right())), int(math.Ceil(r.Bottom())))
	draw.Draw(p, to, image.NewUniform(color.Black), image.Point{}, draw.Src)
}

// shrink makes the longest edge at most `edge`, each new pixel the mean of the ones it stands for.
func shrink(p *image.RGBA, edge float64) *image.RGBA {
	w, h := p.Rect.Dx(), p.Rect.Dy()
	k := edge / float64(max(w, h))
	if k >= 1 {
		return p
	}
	nw, nh := max(1, int(math.Round(float64(w)*k))), max(1, int(math.Round(float64(h)*k)))
	out := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := range nh {
		y0, y1 := y*h/nh, max(y*h/nh+1, (y+1)*h/nh)
		for x := range nw {
			x0, x1 := x*w/nw, max(x*w/nw+1, (x+1)*w/nw)
			var r, g, b, n int
			for j := y0; j < y1; j++ {
				row := p.Pix[j*p.Stride+x0*4 : j*p.Stride+x1*4]
				for i := 0; i < len(row); i += 4 {
					r, g, b, n = r+int(row[i]), g+int(row[i+1]), b+int(row[i+2]), n+1
				}
			}
			at := out.Pix[y*out.Stride+x*4:]
			at[0], at[1], at[2], at[3] = uint8(r/n), uint8(g/n), uint8(b/n), 255
		}
	}
	return out
}

// drawnSize is the size an app draws its window at. Windows stretches an app that does not know about a
// screen's scale, so such an app draws a smaller (or larger) picture than the window that is seen. canvas is
// the size of what the app draws on, as Windows tells it, and sameScale is whether the app draws for the
// scale of its screen. False when the two do not fit together: then a picture would not match the places of
// the controls, and the masks over password fields would miss.
func drawnSize(w, h, canvasW, canvasH int, sameScale bool) (dw, dh int, ok bool) {
	if canvasW <= 0 || canvasH <= 0 {
		return w, h, sameScale
	}
	if abs(canvasW-w) <= 1 && abs(canvasH-h) <= 1 {
		return w, h, sameScale
	}
	x, y := float64(canvasW)/float64(w), float64(canvasH)/float64(h)
	if x < 0.2 || x > 5 || math.Abs(x/y-1) > 0.03 {
		return 0, 0, false
	}
	return canvasW, canvasH, true
}

func abs(n int) int { return max(n, -n) }

// stretch makes a picture the size of the window it is of.
func stretch(p *image.RGBA, w, h int) *image.RGBA {
	from := p.Rect.Size()
	if from.X == w && from.Y == h {
		return p
	}
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		row := p.Pix[(y*from.Y/h)*p.Stride:]
		to := out.Pix[y*out.Stride:]
		for x := range w {
			copy(to[x*4:x*4+4], row[(x*from.X/w)*4:])
		}
	}
	return out
}
