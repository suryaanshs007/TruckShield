CORE := ../lib/TruckShieldCore/src
CXX ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -Wno-unused-parameter -I$(CORE)
SRC := $(wildcard $(CORE)/*.cpp)
BUILD := build

all: $(BUILD)/tsdevice $(BUILD)/test_core

$(BUILD)/tsdevice: main.cpp $(SRC) $(wildcard $(CORE)/*.h)
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) -o $@ main.cpp $(SRC)

$(BUILD)/test_core: ../test/test_core.cpp $(SRC) $(wildcard $(CORE)/*.h)
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) -fsanitize=address,undefined -g -o $@ ../test/test_core.cpp $(SRC)

test: $(BUILD)/test_core
	./$(BUILD)/test_core

clean:
	rm -rf $(BUILD)
.PHONY: all test clean
