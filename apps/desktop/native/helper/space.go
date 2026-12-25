// Pixels and points.
//
// Windows measures the screen in pixels, and every display can have a scale of its own. The engine
// and Bungee's own windows measure in points, laid out the way Chromium lays out displays, because
// that is where Electron draws Bungee's pointer. The first display starts at 0,0 in both. Each other
// one is put against the display it touches, and keeps its place along that edge in proportion.

package main

import "math"

type placed struct {
	Display
	Points Rect
}

type Space []placed

func newSpace(all []Display) Space {
	var out Space
	var left []Display
	for _, d := range all {
		if d.Scale <= 0 {
			d.Scale = 1
		}
		if d.Primary && len(out) == 0 {
			out = append(out, alone(d))
		} else {
			left = append(left, d)
		}
	}
	if len(out) == 0 && len(left) > 0 {
		d := left[0]
		left = left[1:]
		out = append(out, alone(d))
	}
	// The display placed last is asked first which others touch it.
	parents := append(Space{}, out...)
	for len(parents) > 0 {
		p := parents[len(parents)-1]
		parents = parents[:len(parents)-1]
		var still []Display
		for _, d := range left {
			if pts, ok := beside(p, d); ok {
				n := placed{d, pts}
				out = append(out, n)
				parents = append(parents, n)
			} else {
				still = append(still, d)
			}
		}
		left = still
	}
	// Windows does not leave displays apart from each other. If it ever did, they would still need a place.
	for _, d := range left {
		out = append(out, alone(d))
	}
	return out
}

func alone(d Display) placed {
	return placed{d, Rect{math.Floor(d.Pixels.X / d.Scale), math.Floor(d.Pixels.Y / d.Scale), math.Ceil(d.Pixels.W / d.Scale), math.Ceil(d.Pixels.H / d.Scale)}}
}

// beside puts d against p when they touch.
func beside(p placed, d Display) (Rect, bool) {
	a, b := p.Pixels, d.Pixels
	left, top := max(a.X, b.X), max(a.Y, b.Y)
	right, bottom := min(a.Right(), b.Right()), min(a.Bottom(), b.Bottom())
	sideways := left == right && a.Y <= b.Bottom() && b.Y <= a.Bottom()
	stacked := top == bottom && a.X <= b.Right() && b.X <= a.Right()
	if !sideways && !stacked {
		return Rect{}, false
	}
	size := Rect{W: math.Ceil(b.W / d.Scale), H: math.Ceil(b.H / d.Scale)}
	// Touching at a corner only: below, then to the left, then above.
	under, before := false, false
	switch {
	case sideways && stacked:
		sideways = a.Bottom() != top && a.X == left
		under, before = a.Bottom() == top, true
	case sideways:
		before = a.X == left
	default:
		under = a.Y != top
	}
	if sideways {
		size.X = p.Points.Right()
		if before {
			size.X = p.Points.X - size.W
		}
		size.Y = p.Points.Y + along(a.H, b.Y-a.Y, b.Bottom()-a.Y, p.Points.H, size.H, p.Scale, d.Scale)
		return size, true
	}
	size.Y = p.Points.Y - size.H
	if under {
		size.Y = p.Points.Bottom()
	}
	size.X = p.Points.X + along(a.W, b.X-a.X, b.Right()-a.X, p.Points.W, size.W, p.Scale, d.Scale)
	return size, true
}

// along is where a display starts on the edge it shares, in points from the start of the other one.
// begin and end are where it starts and ends in pixels, and length is how long the other one is.
func along(length, begin, end, points, size, theirs, own float64) float64 {
	switch {
	case end == length && begin != 0:
		return points - size
	case begin >= 0 && begin <= length:
		return math.Floor(begin / theirs)
	case end >= 0 && end <= length:
		return points - size - math.Floor((length-end)/theirs)
	default:
		return math.Floor(begin / own)
	}
}

func away(p Pt, r Rect) float64 {
	dx := max(r.X-p.X, 0, p.X-(r.Right()-1))
	dy := max(r.Y-p.Y, 0, p.Y-(r.Bottom()-1))
	return math.Hypot(dx, dy)
}

func (s Space) nearest(p Pt, of func(placed) Rect) placed {
	if len(s) == 0 {
		return placed{Display: Display{Scale: 1}}
	}
	best, dist := s[0], math.Inf(1)
	for _, d := range s {
		if n := away(p, of(d)); n < dist {
			best, dist = d, n
		}
	}
	return best
}

func inPixels(d placed) Rect { return d.Pixels }
func inPoints(d placed) Rect { return d.Points }

// of is the display most of a rect is on, by its middle.
func (s Space) of(r Rect) placed { return s.nearest(r.Middle(), inPixels) }

func (d placed) point(p Pt) Pt {
	return Pt{d.Points.X + (p.X-d.Pixels.X)/d.Scale, d.Points.Y + (p.Y-d.Pixels.Y)/d.Scale}
}

// Point turns pixels into points.
func (s Space) Point(p Pt) Pt { return s.nearest(p, inPixels).point(p) }

// Points turns a rect of pixels into points, all of it by the scale of the display it is mostly on.
func (s Space) Points(r Rect) Rect {
	d := s.of(r)
	o := d.point(Pt{r.X, r.Y})
	return Rect{o.X, o.Y, r.W / d.Scale, r.H / d.Scale}
}

// Pixel turns points into pixels.
func (s Space) Pixel(p Pt) Pt {
	d := s.nearest(p, inPoints)
	return Pt{math.Round(d.Pixels.X + (p.X-d.Points.X)*d.Scale), math.Round(d.Pixels.Y + (p.Y-d.Points.Y)*d.Scale)}
}

// Pixels turns a rect of points into pixels.
func (s Space) Pixels(r Rect) Rect {
	d := s.nearest(r.Middle(), inPoints)
	return Rect{math.Round(d.Pixels.X + (r.X-d.Points.X)*d.Scale), math.Round(d.Pixels.Y + (r.Y-d.Points.Y)*d.Scale), math.Round(r.W * d.Scale), math.Round(r.H * d.Scale)}
}
