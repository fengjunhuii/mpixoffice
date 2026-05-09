// palettes.js — 6 color palettes for character sprites
// US-010: different skin/hair/clothing colors to distinguish characters
// Color indices: 0=transparent, 1=outline, 2=skin, 3=hair, 4=shirt, 5=pants, 6=shoes, 7=eye, 8=detail

var PALETTES = [
    { // Palette 0: Blue shirt, brown hair, light skin
        name: 'Classic Blue',
        colors: {
            0: null,          // transparent
            1: '#1a1a2e',     // outline
            2: '#f5c6a0',     // skin
            3: '#6b4226',     // hair (brown)
            4: '#4a6fa5',     // shirt (blue)
            5: '#3d3d5c',     // pants (dark)
            6: '#2a2a2a',     // shoes
            7: '#ffffff',     // eye white
            8: '#333333'      // detail
        }
    },
    { // Palette 1: Red shirt, blonde hair, fair skin
        name: 'Red Blonde',
        colors: {
            0: null,
            1: '#1a1a2e',
            2: '#fce4c8',
            3: '#d4a843',     // hair (blonde)
            4: '#c0392b',     // shirt (red)
            5: '#2c3e50',     // pants
            6: '#1a1a1a',     // shoes
            7: '#ffffff',
            8: '#333333'
        }
    },
    { // Palette 2: Green shirt, black hair, medium skin
        name: 'Green Black',
        colors: {
            0: null,
            1: '#1a1a2e',
            2: '#d4a574',     // skin (medium)
            3: '#1a1a1a',     // hair (black)
            4: '#27ae60',     // shirt (green)
            5: '#2c3e50',     // pants
            6: '#333333',     // shoes
            7: '#ffffff',
            8: '#333333'
        }
    },
    { // Palette 3: Purple shirt, red hair, fair skin
        name: 'Purple Red',
        colors: {
            0: null,
            1: '#1a1a2e',
            2: '#fce4c8',
            3: '#a93226',     // hair (red)
            4: '#8e44ad',     // shirt (purple)
            5: '#34495e',     // pants
            6: '#2a2a2a',     // shoes
            7: '#ffffff',
            8: '#333333'
        }
    },
    { // Palette 4: Orange shirt, gray hair, tan skin
        name: 'Orange Gray',
        colors: {
            0: null,
            1: '#1a1a2e',
            2: '#c8a882',     // skin (tan)
            3: '#95a5a6',     // hair (gray)
            4: '#e67e22',     // shirt (orange)
            5: '#2c3e50',     // pants
            6: '#333333',     // shoes
            7: '#ffffff',
            8: '#333333'
        }
    },
    { // Palette 5: White shirt, dark skin, dark hair
        name: 'White Dark',
        colors: {
            0: null,
            1: '#1a1a2e',
            2: '#8d6e4c',     // skin (dark)
            3: '#2c1810',     // hair (dark brown)
            4: '#ecf0f1',     // shirt (white)
            5: '#2c3e50',     // pants
            6: '#1a1a1a',     // shoes
            7: '#ffffff',
            8: '#333333'
        }
    }
];
